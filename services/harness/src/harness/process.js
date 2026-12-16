const path = require('path')
const fs = require('fs')
const { spawn } = require('child_process')
const config = require('../config')
const paths = require('../store/paths')
const { ensureDir } = require('../store/jsonFile')
const { killTree } = require('./processTree')

const ENV = process.env
const HARNESS_ENV_DIR = ENV.HARNESS_ENV_DIR
const SERVICE_ROOT = path.resolve(__dirname, '..', '..')
const BIN = path.join(SERVICE_ROOT, 'bin', 'harness')
const RUN_WITH_ENV = path.join(SERVICE_ROOT, 'scripts', 'run-with-env-dir')

const resolveEnvDir = () => HARNESS_ENV_DIR || path.join(SERVICE_ROOT, 'env-dir')

const cancelLaunch = cancelHandoff => {
  try {
    cancelHandoff?.()
  } catch (error) {
    // The unclaimed ticket still expires if SQLite is busy during cleanup.
    process.stderr.write(`harness could not cancel session handoff: ${error.message}\n`)
  }
}

// Spawn a fully detached process that outlives the parent. stdio is ignored;
// the child is expected to manage its own log files.
const spawnDetached = (command, args, { cancelHandoff, onExit, ...opts } = {}) => {
  const child = spawn(command, args, {
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
    ...opts,
  })
  child.once('error', (err) => {
    process.stderr.write(`harness daemon could not start: ${err.message}\n`)
  })
  if (onExit) child.once('exit', onExit)
  child.unref()
  if (!child.pid) throw new Error('Harness daemon could not start')
  if (cancelHandoff) {
    const cancel = () => cancelLaunch(cancelHandoff)
    child.once('error', cancel)
    child.once('spawn', () => child.off('error', cancel))
  }
  return child.pid
}

// The Windows SEA sets execPath to its sibling node.exe for plain scripts.
// argv[0] still names the embedded CLI. Both Windows entries load env-dir in JS.
const launchCommand = args => {
  if (process.platform !== 'win32') return [RUN_WITH_ENV, [resolveEnvDir(), process.execPath, BIN, ...args]]
  // Workflow requests already persisted their inputs before handing off.
  if (args[0] === 'workflow' && args[4] !== '--prepared') args = [...args, '--prepared']
  if (require('node:sea').isSea()) return [process.argv[0], args]
  return [process.execPath, [BIN, ...args]]
}

const launchHarness = (cliArgs, opts) => {
  // Redirect before exec: env loading and CLI imports can fail before attachLog.
  const file = paths.daemonLog(cliArgs[1], config.writeDir)
  ensureDir(path.dirname(file))
  const fd = fs.openSync(file, 'a', 0o600)
  try {
    fs.writeSync(fd, `[${new Date().toISOString()}] launching ${cliArgs.join(' ')}\n`)
    const stdio = [...(opts.stdio || ['ignore', 'ignore', 'ignore'])]
    stdio[1] = fd
    stdio[2] = fd
    const [command, args] = launchCommand(cliArgs)
    return spawnDetached(command, args, {
      cwd: process.platform === 'win32' ? process.cwd() : SERVICE_ROOT,
      ...opts,
      stdio,
      onExit: code => {
        // An abrupt exit may leave no terminal run event. The scheduler
        // still has to acquire the lease and recover the saved attempt.
        if (code !== 0 && cliArgs[2] === '--run-id') {
          require('./agentEvents').notifyFinish(cliArgs[1], cliArgs[3], config.writeDir)
        }
      },
      env: { ...ENV, ...opts.env, HARNESS_LOG_FILE: file },
    })
  } finally {
    fs.closeSync(fd)
  }
}

const spawnHarness = (cliArgs, opts = {}) => {
  try {
    return launchHarness(cliArgs, opts)
  } catch (error) {
    cancelLaunch(opts.cancelHandoff)
    throw error
  }
}

// Standalone Windows CLI launches have no NATS worker. The caller owns the
// session lock until spawnOptions reserves the child's single-use lease.
const spawnLocal = (args, lock) => {
  // Harness.spawnWorkflow includes the CLI-only flag. The spawn protocol
  // accepts just the mode and optional resume flag.
  const prepared = Array.isArray(args) && args[0] === 'workflow' && args[4] === '--prepared'
  require('./spawnProtocol').validateArgs(prepared ? [...args.slice(0, 4), ...args.slice(5)] : args)
  const sessionId = args[1]
  if (fs.existsSync(paths.controlFile(sessionId, config.writeDir)) ||
      fs.existsSync(paths.runAfterCancelFile(sessionId, config.writeDir))) {
    throw Object.assign(new Error('stopped'), { code: 'stopped' })
  }
  return spawnHarness(args, lock.spawnOptions())
}

const isAlive = (pid) => {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

const signal = (pid, sig = 'SIGTERM') => {
  if (!pid) return false
  try {
    if (process.platform === 'win32' && (sig === 'SIGTERM' || sig === 'SIGKILL')) return killTree(Math.abs(pid), sig)
    process.kill(pid, sig)
    return true
  } catch {
    return false
  }
}

module.exports = { spawnDetached, spawnHarness, spawnLocal, isAlive, signal }
