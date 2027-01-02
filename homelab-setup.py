#!/usr/bin/env python3
"""Enroll an Ubuntu/NetworkManager host, or refresh its DNS and approved SSH keys."""
import argparse
import fcntl
import ipaddress
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request

STATE_DIR = Path('/var/lib/homelab-enrollment')
STATE_FILE = STATE_DIR / 'state.json'
CLIENT_FILE = Path('/usr/local/lib/homelab-enrollment/setup.py')
BEGIN = '# BEGIN HOMELAB MANAGED KEYS'
END = '# END HOMELAB MANAGED KEYS'


def run(*args, capture=False):
    result = subprocess.run(args, check=True, text=True, stdout=subprocess.PIPE if capture else None)
    return result.stdout.strip() if capture else None


def atomic_write(path, text, mode=0o600, owner=None):
    if path.is_symlink():
        raise RuntimeError(f'Refusing symlink: {path}')
    descriptor, temporary = tempfile.mkstemp(prefix=f'.{path.name}.', dir=path.parent)
    try:
        with os.fdopen(descriptor, 'w') as output:
            output.write(text)
            output.flush()
            os.fsync(output.fileno())
            os.fchmod(output.fileno(), mode)
            if owner:
                os.fchown(output.fileno(), *owner)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def private_directory(path, uid=0, gid=0):
    if path.is_symlink():
        raise RuntimeError(f'Refusing symlink directory: {path}')
    existed = path.exists()
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not existed:
        os.chown(path, uid, gid)
    if path.stat().st_uid != uid:
        raise RuntimeError(f'Unexpected owner: {path}')
    os.chmod(path, 0o700)
    os.chown(path, uid, gid)


def server_origin(value):
    parsed = urllib.parse.urlsplit(value)
    if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password or parsed.path not in ('', '/') or parsed.query or parsed.fragment:
        raise RuntimeError('--server must be the Pi HTTP(S) origin, including port if needed')
    return f'{parsed.scheme}://{parsed.netloc}'


def network(server):
    host = urllib.parse.urlsplit(server).hostname
    server_ip = socket.gethostbyname(host)
    routes = json.loads(run('ip', '-j', '-4', 'route', 'get', server_ip, capture=True))
    route = routes[0]
    interface = route.get('dev')
    address = route.get('prefsrc') or route.get('src')
    if not interface or interface == 'lo' or not address:
        raise RuntimeError('Cannot find a LAN interface/address for the Pi')
    ipaddress.IPv4Address(address)
    connection = run('nmcli', '-g', 'GENERAL.CON-UUID', 'device', 'show', interface, capture=True)
    if not re.fullmatch(r'[0-9a-fA-F-]{36}', connection):
        raise RuntimeError('The connection to the Pi must be managed by NetworkManager')
    return interface, address, connection


class NoRedirect(urllib.request.HTTPRedirectHandler):
    # Do not forward enrollment credentials to redirect destinations.
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request(server, path, token, body):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(server + '/key-exchange/' + path,
                                 data=json.dumps(body).encode(), method='POST',
                                 headers=headers)
    try:
        with opener.open(req, timeout=30) as response:
            return json.loads(response.read(65536))
    except urllib.error.HTTPError as error:
        try:
            message = json.loads(error.read(8192)).get('error', str(error.code))
        except (ValueError, AttributeError):
            message = f'HTTP {error.code}'
        raise RuntimeError(f'Pi enrollment API: {message}') from None


def validate_settings(settings, state):
    if settings.get('name') != state['name'] or settings.get('user') != state['user']:
        raise RuntimeError('Pi returned a different machine identity')
    zone = settings.get('zone', '')
    if len(zone) > 253 or not re.fullmatch(r'[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?', zone):
        raise RuntimeError('Pi returned an invalid DNS zone')
    ipaddress.IPv4Address(settings['dnsServer'])
    if settings.get('hostname') != state['name'] + '.' + zone:
        raise RuntimeError('Pi returned an invalid hostname')
    keys = settings.get('authorizedKeys')
    if not isinstance(keys, list) or any(not isinstance(key, str) or not re.fullmatch(r'ssh-ed25519 [A-Za-z0-9+/]{68}', key) for key in keys):
        raise RuntimeError('Pi returned invalid SSH keys')
    peers = settings.get('peers', [])
    if not isinstance(peers, list):
        raise RuntimeError('Pi returned invalid SSH peers')
    for peer in peers:
        if not isinstance(peer, dict) or not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,62}', peer.get('name', '')):
            raise RuntimeError('Pi returned an invalid peer name')
        if not re.fullmatch(r'[a-z_][a-z0-9_-]{0,31}', peer.get('user', '')) or peer['user'] == 'root':
            raise RuntimeError('Pi returned an invalid peer user')
        if not re.fullmatch(r'[a-z0-9][a-z0-9.-]{0,252}', peer.get('hostname', '')):
            raise RuntimeError('Pi returned an invalid peer hostname')
        ipaddress.IPv4Address(peer['ipv4'])


def install_ssh_config(account, peers, identity):
    directory = Path(account.pw_dir) / '.ssh'
    target = directory / 'config'
    if target.is_symlink():
        raise RuntimeError('Refusing symlink SSH config')
    include = 'Include ~/.ssh/homelab.conf'
    text = target.read_text() if target.exists() else ''
    if include not in text.splitlines():
        atomic_write(target, include + '\n' + text, owner=(account.pw_uid, account.pw_gid))
    lines = ['# Managed by homelab enrollment.']
    for peer in peers:
        aliases = list(dict.fromkeys([peer['name'], peer['hostname']]))
        if peer['name'] == 'pi':
            aliases.append('vpc')
        lines.extend(['Host ' + ' '.join(aliases), '    HostName ' + peer['ipv4'],
                      '    User ' + peer['user'], '    IdentityFile "' + identity + '"',
                      '    IdentitiesOnly yes', ''])
    atomic_write(directory / 'homelab.conf', '\n'.join(lines) + '\n', owner=(account.pw_uid, account.pw_gid))


def register_toolkit_hosts(account, hosts, required=False, source=''):
    # Load the login user's toolkit environment, including during root timer runs.
    # Execute toolkit code as that user so registry files never become root-owned.
    command = r'''
set -e
required=$1
source=$2
shift 2
remote=
if [ -n "$source" ]; then
    remote="$source/remote"
elif [ -n "${TOOLKIT_SRC_PATH:-}" ]; then
    remote="$TOOLKIT_SRC_PATH/remote"
else
    remote=$(command -v remote || true)
fi
if [ -z "${UTIL_PATH:-}" ] || [ ! -x "$remote" ]; then
    if [ "$required" = 1 ]; then
        echo 'error: configure UTIL_PATH and install remote or set TOOLKIT_SRC_PATH' >&2
        exit 1
    fi
    echo 'Toolkit host registration skipped: remote or UTIL_PATH is not configured.' >&2
    exit 0
fi
sh "$(dirname "$remote")/remote.bin/setup"
while [ "$#" -gt 0 ]; do
    "$remote" host load "$1" "$2" --user "$3" --port "$4" --identity-file "$5"
    shift 5
done
'''
    arguments = ['1' if required else '0', source]
    for host in hosts:
        arguments.extend([host['name'], host['host'], host['user'], str(host['port']), host['identity']])
    as_user = [] if os.geteuid() == account.pw_uid else ['runuser', '-u', account.pw_name, '--']
    run(*as_user, 'env', 'HOME=' + account.pw_dir, 'bash', '-lc', command, 'homelab-remotes', *arguments)


def install_keys(account, keys):
    directory = Path(account.pw_dir) / '.ssh'
    private_directory(directory, account.pw_uid, account.pw_gid)
    target = directory / 'authorized_keys'
    if target.is_symlink():
        raise RuntimeError('Refusing symlink authorized_keys')
    text = target.read_text() if target.exists() else ''
    lines = text.splitlines()
    if lines.count(BEGIN) != lines.count(END) or lines.count(BEGIN) > 1:
        raise RuntimeError('Malformed managed authorized_keys block; repair it manually')
    if BEGIN in lines:
        start, end = lines.index(BEGIN), lines.index(END)
        if end < start:
            raise RuntimeError('Malformed managed authorized_keys block')
        lines[start:end + 1] = [BEGIN, *keys, END]
    else:
        lines.extend([BEGIN, *keys, END])
    updated = '\n'.join(lines) + '\n'
    if updated != text:
        atomic_write(target, updated, owner=(account.pw_uid, account.pw_gid))


def create_key(account, identity):
    directory = Path(account.pw_dir) / '.ssh'
    private_directory(directory, account.pw_uid, account.pw_gid)
    key = Path(identity)
    if key.is_symlink() or Path(str(key) + '.pub').is_symlink():
        raise RuntimeError('Refusing a symlink key file')
    as_user = [] if os.geteuid() == account.pw_uid else ['runuser', '-u', account.pw_name, '--']
    if not key.exists():
        # Run as the target user; never create a private key owned by root in their home.
        run(*as_user, 'ssh-keygen', '-q', '-t', 'ed25519', '-N', '',
            '-f', str(key), '-C', account.pw_name + '@' + socket.gethostname())
    public = run(*as_user, 'ssh-keygen', '-y', '-f', str(key), capture=True)
    if not public.startswith('ssh-ed25519 '):
        raise RuntimeError('Existing homelab_ed25519 is not an Ed25519 key')
    atomic_write(Path(str(key) + '.pub'), public + '\n', 0o644, (account.pw_uid, account.pw_gid))
    return public


def install_timer(user_mode=False):
    CLIENT_FILE.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
    if CLIENT_FILE.parent.is_symlink() or CLIENT_FILE.parent.stat().st_uid != os.geteuid():
        raise RuntimeError('Unexpected enrollment client directory')
    atomic_write(CLIENT_FILE, Path(__file__).read_text(), 0o755)
    units = Path.home() / '.config/systemd/user' if user_mode else Path('/etc/systemd/system')
    units.mkdir(parents=True, exist_ok=True)
    if units.is_symlink() or units.stat().st_uid != os.geteuid():
        raise RuntimeError('Unexpected systemd unit directory')
    command = '/usr/bin/python3 %h/.local/lib/homelab-enrollment/setup.py --refresh --user-mode' if user_mode else '/usr/bin/python3 /usr/local/lib/homelab-enrollment/setup.py --refresh'
    atomic_write(units / 'homelab-enrollment.service', '''[Unit]
Description=Refresh homelab DNS registration and approved SSH keys
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
ExecStart=COMMAND
UMask=0077
TimeoutStartSec=60
'''.replace('COMMAND', command), 0o644)
    atomic_write(units / 'homelab-enrollment.timer', '''[Unit]
Description=Keep homelab registration current

[Timer]
OnBootSec=1min
OnUnitActiveSec=5min
RandomizedDelaySec=15s
Unit=homelab-enrollment.service

[Install]
WantedBy=timers.target
''', 0o644)
    systemctl = ['systemctl', '--user'] if user_mode else ['systemctl']
    run(*systemctl, 'daemon-reload')
    run(*systemctl, 'enable', '--now', 'homelab-enrollment.timer')


def configure_dns(settings, interface, connection):
    # A full profile activation clears DHCPv6 DNS as well as the IPv4 resolver.
    run('nmcli', 'connection', 'modify', 'uuid', connection,
        'ipv4.dns', settings['dnsServer'], 'ipv4.ignore-auto-dns', 'yes',
        '+ipv4.dns-search', settings['zone'], 'ipv6.dns', '', 'ipv6.ignore-auto-dns', 'yes')
    run('nmcli', '--wait', '30', 'connection', 'up', 'uuid', connection, 'ifname', interface)
    if shutil.which('resolvectl'):
        run('resolvectl', 'flush-caches')


def main():
    global STATE_DIR, STATE_FILE, CLIENT_FILE
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--server')
    parser.add_argument('--name')
    parser.add_argument('--user')
    parser.add_argument('--identity', help='Existing Ed25519 private key path; only its public key is sent')
    parser.add_argument('--refresh', action='store_true')
    parser.add_argument('--user-mode', action='store_true', help='Enroll the current user without sudo; requires SSH and DNS already configured, refresh runs while the user manager is active')
    parser.add_argument('--adopt', action='store_true', help='Manage an existing DNS A record matching this machine address')
    args = parser.parse_args()
    if args.refresh and args.adopt:
        raise RuntimeError('--refresh and --adopt cannot be combined')
    if args.user_mode:
        if os.geteuid() == 0:
            raise RuntimeError('Run --user-mode as the target login user, without sudo')
        if STATE_DIR.exists():
            raise RuntimeError('System enrollment state already exists; use the system client')
        STATE_DIR = Path.home() / '.local/state/homelab-enrollment'
        STATE_FILE = STATE_DIR / 'state.json'
        CLIENT_FILE = Path.home() / '.local/lib/homelab-enrollment/setup.py'
    elif os.geteuid() != 0:
        raise RuntimeError('Run with sudo; DNS and SSH setup require local administrator access')
    os.umask(0o077)
    private_directory(STATE_DIR, os.geteuid(), os.getegid())
    lock = open(STATE_DIR / 'lock', 'a')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise RuntimeError('Another enrollment/refresh is running; retry shortly') from None
    if STATE_FILE.is_symlink():
        raise RuntimeError('Refusing symlink enrollment state')
    state = json.loads(STATE_FILE.read_text()) if STATE_FILE.exists() else None
    if args.refresh:
        if not state:
            raise RuntimeError('Enroll this machine first')
    else:
        if not args.name or not re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', args.name):
            raise RuntimeError('--name must be a single DNS label')
        if not args.user or not re.fullmatch(r'[a-z_][a-z0-9_-]{0,31}', args.user) or args.user == 'root':
            raise RuntimeError('--user must be an existing non-root Linux user')
        server = server_origin(args.server or '')
        if state and any(state[field] != value for field, value in [('name', args.name), ('user', args.user), ('server', server)]):
            raise RuntimeError('This machine is already enrolled with a different identity or Pi')
        state = state or {'name': args.name, 'user': args.user, 'server': server}
    account = pwd.getpwnam(state['user'])
    if account.pw_uid == 0:
        raise RuntimeError('Do not enroll a root account')
    if args.user_mode and account.pw_uid != os.geteuid():
        raise RuntimeError('--user-mode can only enroll the current login user')
    identity = str(Path(args.identity).absolute()) if args.identity else state.get('identity', str(Path(account.pw_dir) / '.ssh/homelab_ed25519'))
    if any(character in identity for character in '\r\n"\\') or '%' in identity:
        raise RuntimeError('Unsupported SSH identity path')
    if state.get('identity') and state['identity'] != identity:
        raise RuntimeError('This machine is already enrolled with a different SSH identity')
    if state.get('credential') and not state.get('pending') and not state.get('identity') and identity != str(Path(account.pw_dir) / '.ssh/homelab_ed25519'):
        raise RuntimeError('Keep the homelab_ed25519 identity used by the previous setup')
    if args.identity and not Path(identity).is_file():
        raise RuntimeError('--identity must point to an existing private key')
    state['identity'] = identity
    for tool in ['nmcli', 'ip', 'systemctl']:
        if not shutil.which(tool):
            raise RuntimeError(f'{tool} is required; this script supports systemd/NetworkManager Linux')
    interface, ip, connection = network(state['server'])
    if not args.refresh:
        if not shutil.which('sshd') or not shutil.which('ssh-keygen'):
            if args.user_mode:
                raise RuntimeError('User mode requires openssh-server and openssh-client already installed')
            if not shutil.which('apt-get'):
                raise RuntimeError('Install openssh-server and openssh-client first')
            run('apt-get', 'update')
            run('apt-get', 'install', '-y', 'openssh-server', 'openssh-client')
        public = create_key(account, identity)
    if not state.get('credential'):
        if args.refresh:
            raise RuntimeError('Run setup locally to complete enrollment first')
        state['credential'] = secrets.token_urlsafe(32)
        state['pending'] = True
        state['adopt'] = args.adopt
        atomic_write(STATE_FILE, json.dumps(state) + '\n')
    if state.get('pending') and not args.refresh:
        settings = request(state['server'], 'enroll', state['credential'],
                           {'name': state['name'], 'user': state['user'], 'publicKey': public, 'ipv4': ip,
                            'credential': state['credential'], 'adopt': args.adopt or state.get('adopt', False)})
        credential = settings.get('credential', '')
        if not re.fullmatch(r'[A-Za-z0-9_-]{43}', credential):
            raise RuntimeError('Pi did not return a machine credential')
        state['credential'] = credential
        state.pop('pending', None)
        state.pop('adopt', None)
        # Persist before any local setup that can fail, including validation of other settings.
        atomic_write(STATE_FILE, json.dumps(state) + '\n')
    else:
        settings = request(state['server'], 'sync', state['credential'], {'ipv4': ip})
    validate_settings(settings, state)
    install_keys(account, settings['authorizedKeys'])
    install_ssh_config(account, settings.get('peers', []), identity)
    atomic_write(STATE_FILE, json.dumps(state) + '\n')
    if not args.refresh:
        if not args.user_mode:
            run('systemctl', 'enable', '--now', 'ssh.service')
        install_timer(args.user_mode)
        if settings.get('dnsApplied'):
            if not args.user_mode:
                configure_dns(settings, interface, connection)
        else:
            raise RuntimeError('Enrollment saved and refresh installed, but DNS apply failed: ' + settings.get('dnsError', 'unknown error') + '. Rerun setup once DNS is healthy to configure local DNS.')
    if not settings.get('dnsApplied'):
        raise RuntimeError('DNS apply failed; refresh will retry: ' + settings.get('dnsError', 'unknown error'))
    register_toolkit_hosts(account, [
        {'name': peer['name'], 'host': peer['ipv4'], 'user': peer['user'],
         'port': 22, 'identity': identity}
        for peer in settings.get('peers', [])
    ])
    print(f"Ready: ssh {state['user']}@{settings['hostname']}")
    if not args.refresh:
        print('Public key: ' + identity + '.pub')
        print('Keys exchanged automatically. Existing machines receive this key on their next refresh (up to five minutes).')
        for peer in settings.get('peers', []):
            print('Connect: ssh ' + peer['name'] + ' (' + peer['user'] + '@' + peer['hostname'] + ')')
        print('Refresh timer: homelab-enrollment.timer. Logs: journalctl ' + ('--user ' if args.user_mode else '') + '-u homelab-enrollment.service')
        if args.user_mode:
            print('User mode preserves existing DNS/SSH service settings; refresh runs while your user manager is active.')


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, OSError, KeyError, ValueError, subprocess.CalledProcessError) as error:
        print(f'error: {error}', file=sys.stderr)
        sys.exit(1)
