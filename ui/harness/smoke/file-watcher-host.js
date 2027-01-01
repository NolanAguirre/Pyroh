import { createRequire } from 'node:module'
import { join } from 'node:path'

// One private socket per simulated machine. Only the smoke test can reach this router.
const FILE_WATCHER_SOCKET = process.env.FILE_WATCHER_SOCKET
if (!process.send || FILE_WATCHER_SOCKET !== join(process.cwd(), 'go.sock')) {
  throw new Error('Run this fixture through file-watcher-real.smoke.js')
}
const require = createRequire(new URL('../../../services/harness/package.json', import.meta.url))
const express = require('express')
const app = express()
app.use(express.json())
app.use('/api', require('./src/server/routes'))
app.use((error, req, res, next) => res.status(error.status || 500).json({ error: error.message }))
app.listen(join(process.cwd(), 'harness.sock'))
