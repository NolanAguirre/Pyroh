import { access, chmod, lstat, mkdir, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { claudeError, runClaudeProcess } from './claude-process.js'

const PATH = process.env.PATH || '/usr/local/bin:/usr/bin:/bin'
const LANG = process.env.LANG || 'C.UTF-8'

export const claudeSettings = {
  disableAllHooks: true,
  disableClaudeAiConnectors: true,
  disableBundledSkills: true,
  disableWorkflows: true,
  autoMemoryEnabled: false,
  enabledPlugins: {},
  permissions: { defaultMode: 'dontAsk' }
}

const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`

const privateDirectory = async directory => {
  try {
    await mkdir(directory, { mode: 0o700 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid()) {
    throw claudeError('Claude account directory is unsafe', 'claude_unsafe_state', 503)
  }
  await chmod(directory, 0o700)
  return directory
}

const installedCommand = async () => {
  for (const directory of PATH.split(path.delimiter).filter(value => path.isAbsolute(value))) {
    const candidate = path.join(directory, 'claude')
    try {
      await access(candidate, constants.X_OK)
      return await realpath(candidate)
    } catch {
      // Continue through the service's trusted executable search path
    }
  }
  return null
}

const assertUnmanaged = async accountDirectory => {
  // Managed hooks outrank CLI settings. Refuse managed installations instead of
  // silently allowing policy to add executable hooks or different MCP servers.
  const locations = [
    '/etc/claude-code/managed-settings.json',
    '/etc/claude-code/managed-settings.d',
    '/etc/claude-code/managed-mcp.json',
    path.join(accountDirectory, 'managed-settings.json'),
    path.join(accountDirectory, 'managed-settings.d'),
    path.join(accountDirectory, 'managed-mcp.json')
  ]
  for (const location of locations) {
    try {
      await lstat(location)
    } catch (error) {
      if (error.code === 'ENOENT') continue
      throw claudeError('Unable to establish an isolated Claude configuration', 'claude_managed_configuration', 503)
    }
    throw claudeError('This runtime requires an unmanaged personal Claude installation', 'claude_managed_configuration', 503)
  }
}

export const createClaudeAccounts = ({ stateDir }) => {
  if (typeof stateDir !== 'string' || !stateDir.trim()) throw claudeError('Claude requires config.stateDir', 'claude_invalid_config', 500)
  const stateDirectory = path.resolve(stateDir)
  const prepare = async accountId => {
    if (process.platform !== 'linux') throw claudeError('Isolated Claude subscription login is currently supported on Linux only', 'claude_unsupported_platform', 503)
    if (typeof accountId !== 'string' || !accountId.trim() || accountId.length > 256) throw claudeError('Claude requires an authenticated account', 'invalid_account', 401)
    const accountKey = createHash('sha256').update(accountId).digest('hex')
    await mkdir(stateDirectory, { recursive: true, mode: 0o700 })
    const stateRoot = await realpath(stateDirectory)
    const root = await privateDirectory(path.join(stateRoot, 'claude'))
    const accountsRoot = await privateDirectory(path.join(root, 'accounts'))
    const directory = await privateDirectory(path.join(accountsRoot, accountKey))
    const home = await privateDirectory(path.join(directory, 'home'))
    const configDirectory = await privateDirectory(path.join(directory, 'config'))
    const cwd = await privateDirectory(path.join(directory, 'empty'))
    const temporary = await privateDirectory(path.join(directory, 'tmp'))
    await assertUnmanaged(configDirectory)
    const command = await installedCommand()
    const env = {
      PATH,
      LANG,
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_CACHE_HOME: path.join(home, '.cache'),
      XDG_DATA_HOME: path.join(home, '.local', 'share'),
      TMPDIR: temporary,
      CLAUDE_CONFIG_DIR: configDirectory,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_DISABLE_WORKFLOWS: '1',
      CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1',
      DISABLE_AUTOUPDATER: '1',
      ENABLE_TOOL_SEARCH: 'false'
    }
    const baseArgs = ['--setting-sources', '', '--settings', JSON.stringify(claudeSettings)]
    const login = {
      command: command || 'claude',
      args: [...baseArgs, 'auth', 'login'],
      env: { ...env },
      cwd,
      instructions: 'Run this command as the chat service OS user in a local terminal. Complete the native Claude browser login with your personal subscription. The app does not receive login tokens.'
    }
    login.shellCommand = `cd ${quote(cwd)} && env -i ${Object.entries(env).map(([key, value]) => quote(`${key}=${value}`)).join(' ')} ${quote(login.command)} ${login.args.map(quote).join(' ')}`
    return { command, env, cwd, configDirectory, baseArgs, login }
  }
  const inspect = async (accountId, signal) => {
    const account = await prepare(accountId)
    if (!account.command) return { account, status: { provider: 'claude', installed: false, connected: false, login: account.login } }
    try {
      const result = await runClaudeProcess({ ...account, args: [...account.baseArgs, 'auth', 'status'], timeout: 15000, signal })
      let auth
      try {
        auth = JSON.parse(result.stdout)
      } catch {
        throw claudeError('Claude auth status did not return valid JSON', 'claude_auth_status_failed')
      }
      const isolated = typeof auth.configDirectory === 'string' && path.resolve(auth.configDirectory) === account.configDirectory
      const subscription = ['pro', 'max'].includes(String(auth.subscriptionType || '').toLowerCase())
      const connected = result.code === 0 && auth.loggedIn === true && auth.authMethod === 'claude.ai' && isolated && subscription
      return {
        account,
        status: {
          provider: 'claude',
          installed: true,
          connected,
          login: account.login,
          ...(connected ? {} : { reason: !isolated ? 'Claude CLI must report the isolated configDirectory. Use a current native CLI' : !subscription && auth.loggedIn ? 'A personal Pro or Max subscription login is required' : 'Run the native Claude login command for this app account' })
        }
      }
    } catch (error) {
      if (signal?.aborted) throw claudeError('Claude request cancelled', 'aborted', 499)
      return { account, status: { provider: 'claude', installed: error.code !== 'claude_not_installed', connected: false, login: account.login, reason: 'Unable to read native Claude login status', error: error.code || 'claude_auth_status_failed' } }
    }
  }
  const disconnect = async accountId => {
    const account = await prepare(accountId)
    if (!account.command) return
    const result = await runClaudeProcess({ ...account, args: [...account.baseArgs, 'auth', 'logout'], timeout: 15000 })
    if (result.code !== 0) throw claudeError('Claude could not sign out. Try again from Settings.', 'claude_logout_failed')
  }
  return { prepare, inspect, disconnect }
}
