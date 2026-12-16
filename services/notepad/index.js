const os = require('node:os')
const path = require('node:path')
const express = require('express')
const getNote = require('./routes/getNote')
const putNote = require('./routes/putNote')
const listFiles = require('./routes/listFiles')
const createFile = require('./routes/createFile')
const renameFile = require('./routes/renameFile')
const deleteFile = require('./routes/deleteFile')
const { serializeNoteMutation } = require('./files')

const HOST = process.env.HOST
const PORT = process.env.PORT
const WRITE_DIR = process.env.WRITE_DIR || path.join(os.homedir(), '.notepad')

const app = express()
app.use(express.json({ limit: '1mb' }))
app.get('/api/notepad/files', listFiles(WRITE_DIR))
app.post('/api/notepad/files', serializeNoteMutation(createFile(WRITE_DIR)))
app.patch('/api/notepad/files', serializeNoteMutation(renameFile(WRITE_DIR)))
app.delete('/api/notepad/files', serializeNoteMutation(deleteFile(WRITE_DIR)))
app.get('/api/notepad', getNote(WRITE_DIR))
app.put('/api/notepad', serializeNoteMutation(putNote(WRITE_DIR)))

app.listen(PORT, HOST, () => {
  process.stdout.write(`notepad API listening on http://${HOST}:${PORT}\n`)
})
