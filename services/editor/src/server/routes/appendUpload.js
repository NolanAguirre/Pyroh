const express = require('express')
const { httpError } = require('../../store/fileSystem')
const { route } = require('../sendError')
const { appendUpload } = require('../uploads')

const router = express.Router()
const parseChunk = express.raw({ limit: 4 * 1024 * 1024, inflate: false, type: () => true })

const receiveChunk = (req, res) => new Promise((resolve, reject) => {
  const type = req.get('Content-Type')?.split(';')[0].trim().toLowerCase()
  if (type !== 'application/octet-stream') {
    return reject(httpError(415, 'Expected application/octet-stream'))
  }
  parseChunk(req, res, (err) => {
    if (err) return reject(err.status ? httpError(err.status, err.message) : err)
    if (res.destroyed) return reject(httpError(400, 'Upload interrupted'))
    resolve(req.body ?? Buffer.alloc(0))
  })
})

router.put('/uploads/:uploadId', route(async (req, res) => {
  const { uploadId } = req.params
  res.json(await appendUpload(uploadId, req.query.offset, () => receiveChunk(req, res)))
}))

module.exports = router
