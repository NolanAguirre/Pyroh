const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ENV = process.env
const HARNESS_ENV_DIR = ENV.HARNESS_ENV_DIR

// Read the same two layers as run-with-env-dir, before config or any SDK loads.
const loadWindowsEnv = () => {
  const root = path.resolve(HARNESS_ENV_DIR || path.join(__dirname, '../../env-dir'))
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('env-dir not found: ' + root)
  }
  const load = name => {
    const dir = path.join(root, name)
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry.name)) continue
      const value = fs.readFileSync(path.join(dir, entry.name), 'utf8').replace(/^\uFEFF/, '').replace(/[\r\n]+$/, '')
      ENV[entry.name] = /^~(?:[\\/]|$)/.test(value) ? path.join(os.homedir(), value.slice(2)) : value
    }
  }
  load('default')
  const user = ENV.ENV_USER || ENV.USER || ENV.USERNAME
  if (user && user.toLowerCase() !== 'default') {
    if (/^[.]|[\\/:]|\p{Cc}/u.test(user)) throw new Error('Invalid env-dir profile name')
    load(user)
  }
  ENV.HARNESS_ENV_DIR = root
}

module.exports = { loadWindowsEnv }
