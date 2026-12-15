const path = require('path')
const os = require('os')

const { HARNESS_WRITE_DIR, HARNESS_BASE_PATH, PORT, HOST, HARNESS_CATEGORIZER_URL, HARNESS_PUBLIC_URL } = process.env

// Expand a leading `~` to the current user's home dir. Env-dir files are
// exported verbatim, so `~` would otherwise stay literal.
const expandHome = (raw) => {
  if (raw === '~') return os.homedir()
  if (raw.startsWith('~/') || raw.startsWith(`~${path.sep}`)) return path.join(os.homedir(), raw.slice(2))
  return raw
}

const resolveWriteDir = () => {
  const raw = HARNESS_WRITE_DIR || '~/.harness'
  return path.resolve(process.cwd(), expandHome(raw))
}

// Machine-local base path the harness operates within. Work dirs are chosen
// under this and never allowed to escape it.
const resolveWorkBase = () => {
  const raw = HARNESS_BASE_PATH || os.homedir()
  return path.resolve(expandHome(raw))
}

const port = Number(PORT || 6003)

module.exports = {
  writeDir: resolveWriteDir(),
  workBase: resolveWorkBase(),
  host: HOST || '127.0.0.1',
  port,
  // Unset disables automatic terminal naming.
  categorizerUrl: (HARNESS_CATEGORIZER_URL || '').trim().replace(/\/+$/, '') || null,
  // Base URL the categorizer uses to call back into this API.
  publicUrl: (HARNESS_PUBLIC_URL || '').trim().replace(/\/+$/, '') || `http://127.0.0.1:${port}`,
}
