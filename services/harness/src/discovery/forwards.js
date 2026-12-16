const { execFile } = require('node:child_process')
const { readFile } = require('node:fs/promises')
const { isIP } = require('node:net')
const { promisify } = require('node:util')

const run = promisify(execFile)

const listListeners = async () => {
  const args = ['-nP', '+c', '0', '-a', '-u', String(process.getuid()), '-iTCP', '-sTCP:LISTEN', '-Fpcftn']
  const owners = new Map()
  let output
  try {
    output = (await run('lsof', args)).stdout
  } catch (error) {
    // lsof exits with status 1 when no files match.
    if (error.code === 1 && !error.stdout && !error.stderr) return owners
    throw new Error('Could not enumerate TCP listeners')
  }

  let pid
  let command
  let family
  for (const field of output.split('\n')) {
    const value = field.slice(1)
    if (field[0] === 'p') {
      pid = value
      command = ''
    }
    if (field[0] === 'c') command = value
    if (field[0] === 'f') family = ''
    if (field[0] === 't') family = value
    if (field[0] !== 'n' || !(command === 'ssh' || command.startsWith('session-manager'))) continue

    const match = value.match(/^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/)
    if (!match || !/^\d+$/.test(pid) || !['IPv4', 'IPv6'].includes(family)) continue
    const address = match[1] || match[2]
    const host = address === '*' ? (family === 'IPv6' ? '::' : '0.0.0.0') : address
    if (!isIP(host) || host.includes('%')) continue
    if (!owners.has(pid)) owners.set(pid, [])
    owners.get(pid).push({ host, port: Number(match[3]) })
  }
  return owners
}

const processArgs = async pid => {
  try {
    if (process.platform === 'linux') {
      const line = await readFile(`/proc/${pid}/cmdline`, 'utf8')
      return line.split('\0').slice(0, -1)
    }
    const { stdout } = await run('ps', ['-ww', '-p', pid, '-o', 'args='])
    return stdout.trim().split(/\s+/)
  } catch (error) {
    if (process.platform === 'linux' && error.code === 'ENOENT') return []
    throw new Error('Could not read listener owner information')
  }
}

const sshForwards = args => {
  const forwards = []
  let destination = false
  for (let index = 1; index < args.length; index++) {
    const arg = args[index]
    if (!arg.startsWith('-')) {
      if (destination) break
      destination = true
      continue
    }
    // Stop at the first option that takes a value, including in groups like -NTL.
    const option = arg.match(/^-[46AaCfGgKkMNnqsTtVvXxYy]*([BbcDEeFIiJLlmOoPpQRSWw])(.*)$/)
    if (!option) continue
    const value = option[2] || args[++index]
    if (option[1] !== 'L' || !value) continue
    const match = value.match(/^(?:(?:\[([^\]]+)\]|([^:]*)):)?(\d+):(?:\[[^\]]+\]|[^:/]+):6060$/)
    if (match) forwards.push({ bind: match[1] ?? match[2], port: Number(match[3]) })
  }
  return forwards
}

const ssmForwards = args => {
  // The plugin receives the StartSession request before the service URL.
  const request = process.platform === 'linux'
    ? args[2] === 'StartSession' && args[4]
    : args.join(' ').match(/\sStartSession\s+(?:\S+\s+)?(\{.*\})\s+\S+$/)?.[1]
  if (!request) return []
  try {
    const { DocumentName, Parameters } = JSON.parse(request)
    if (!/^AWS-StartPortForwardingSession(?:ToRemoteHost)?$/.test(DocumentName)) return []
    if (String(Parameters.portNumber) !== '6060') return []
    return [{ port: Number(Parameters.localPortNumber) }]
  } catch {
    return []
  }
}

const matchesBind = (bind, host) => {
  const wildcard = host === '0.0.0.0' || host === '::'
  if (bind === '' || bind === '*') return wildcard
  if (bind === undefined && wildcard) return true
  if (bind === undefined || bind === 'localhost') return host === '127.0.0.1' || host === '::1'
  if (isIP(bind) === 6 && !bind.includes('%')) return new URL(`http://[${bind}]`).hostname === `[${host}]`
  return bind === host
}

const listForwards = async () => {
  if (!['linux', 'darwin'].includes(process.platform)) throw new Error('Unsupported platform for forward discovery')
  const endpoints = new Set()
  for (const [pid, listeners] of await listListeners()) {
    const args = await processArgs(pid)
    const name = args[0]?.split('/').pop()
    const forwards = name === 'ssh' ? sshForwards(args) : name === 'session-manager-plugin' ? ssmForwards(args) : []
    for (const { host, port } of listeners) {
      if (!forwards.some(forward => forward.port === port && matchesBind(forward.bind, host))) continue
      const address = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host
      endpoints.add(isIP(address) === 6 ? `[${address}]:${port}` : `${address}:${port}`)
    }
  }
  return [...endpoints]
}

module.exports = { listForwards }
