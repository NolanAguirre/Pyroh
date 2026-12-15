const path = require('node:path')
const { spawnSync } = require('node:child_process')

const SYSTEM_ROOT = process.env.SystemRoot

// Windows has no process-group signals. Use the system tool directly so a
// workspace cannot shadow it, and fall back to terminating the root process.
const killTree = (pid, signal) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  if (process.platform !== 'win32') return process.kill(-pid, signal)
  if (SYSTEM_ROOT && path.isAbsolute(SYSTEM_ROOT)) {
    const result = spawnSync(path.join(SYSTEM_ROOT, 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true, stdio: 'ignore', timeout: 5000,
    })
    if (result.status === 0) return true
  }
  return process.kill(pid, signal)
}

module.exports = { killTree }
