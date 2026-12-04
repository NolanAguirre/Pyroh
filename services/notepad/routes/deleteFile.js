const fs = require('fs/promises')
const path = require('path')
const { DEFAULT_FILE, isNoteFile } = require('../files')
const { readMetadata, writeMetadata } = require('../metadata')

const deleteFile = (writeDir) => async (req, res) => {
  const { file } = req.body || {}
  if (!isNoteFile(file)) return res.status(400).json({ error: 'Invalid note filename' })

  try {
    const filename = path.join(writeDir, file)
    const entry = await fs.lstat(filename).catch((err) => {
      if (err.code !== 'ENOENT') throw err
      return null
    })
    if (entry && !entry.isFile()) return res.status(404).json({ error: 'Note file not found' })

    const metadata = await readMetadata(writeDir)
    const hideDefault = file === DEFAULT_FILE && !metadata.defaultDeleted
    if (hideDefault || metadata.displayNames[file]) {
      if (hideDefault) metadata.defaultDeleted = true
      delete metadata.displayNames[file]
      await writeMetadata(writeDir, metadata)
    }
    if (entry) await fs.unlink(filename)
    return res.status(204).end()
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
}

module.exports = deleteFile
