const os = require('os')
const path = require('path')
const embeddings = require('./shared/config')

const HOST = process.env.HOST
const PORT = process.env.PORT
const WRITE_DIR = process.env.WRITE_DIR

// Env-dir files are exported verbatim, so expand a leading `~` ourselves.
const expandHome = (raw) => {
  if (raw === '~') return os.homedir()
  if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2))
  return raw
}

const config = {
  host: HOST || 'localhost',
  port: Number(PORT || 6008),
  writeDir: path.resolve(expandHome(WRITE_DIR || '~/.mcp-memory')),
  embeddings,
}

module.exports = config
