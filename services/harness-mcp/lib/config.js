const harnessConfig = require('../../harness/src/config')

const HOST = process.env.HOST
const PORT = process.env.PORT
const HARNESS_DEVID_MCP_URL = process.env.HARNESS_DEVID_MCP_URL
const HARNESS_KANBAN_URL = process.env.HARNESS_KANBAN_URL
const HARNESS_NOTEPAD_URL = process.env.HARNESS_NOTEPAD_URL
const HARNESS_TERMINAL_URL = process.env.HARNESS_TERMINAL_URL

const port = Number(PORT || 6020)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT')

const trimUrl = (value, fallback) => (value || fallback).trim().replace(/\/+$/, '')

module.exports = {
  host: HOST || '127.0.0.1',
  port,
  writeDir: harnessConfig.writeDir,
  dbPath: harnessConfig.dbPath,
  devIdUrl: trimUrl(HARNESS_DEVID_MCP_URL, 'http://localhost:6009'),
  kanbanUrl: trimUrl(HARNESS_KANBAN_URL, harnessConfig.kanbanUrl || 'http://127.0.0.1:6011'),
  notepadUrl: trimUrl(HARNESS_NOTEPAD_URL, 'http://localhost:6012'),
  terminalUrl: trimUrl(HARNESS_TERMINAL_URL, 'http://127.0.0.1:6003'),
}
