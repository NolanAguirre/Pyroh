const path = require('path')
const os = require('os')

// Named roots: `name=/abs/path,name2=~/path`. Requests select one with `root=<name>`.
const EDITOR_ROOTS = process.env.EDITOR_ROOTS

const ROOT_NAME = /^[A-Za-z0-9_-]+$/

// Expand a leading `~` to the current user's home dir. Env-dir files are
// exported verbatim, so `~` would otherwise stay literal.
const expandHome = (raw) => {
  if (raw === '~') return os.homedir()
  if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2))
  return raw
}

const resolveWriteDir = () => {
  const raw = process.env.HARNESS_WRITE_DIR || '~/.harness'
  return path.resolve(process.cwd(), expandHome(raw))
}

// Machine-local base path the harness operates within. Work dirs are chosen
// under this and never allowed to escape it.
const resolveWorkBase = () => {
  const raw = process.env.HARNESS_BASE_PATH || os.homedir()
  return path.resolve(expandHome(raw))
}

const parseRoots = () => {
  const roots = new Map()
  for (const pair of (EDITOR_ROOTS || '').split(',')) {
    const index = pair.indexOf('=')
    if (index <= 0) continue
    const name = pair.slice(0, index).trim()
    const raw = pair.slice(index + 1).trim()
    if (!ROOT_NAME.test(name) || !raw) continue
    roots.set(name, path.resolve(expandHome(raw)))
  }
  return roots
}

module.exports = {
  writeDir: resolveWriteDir(),
  workBase: resolveWorkBase(),
  roots: parseRoots(),
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 6004),
}
