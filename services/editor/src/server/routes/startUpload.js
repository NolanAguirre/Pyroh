const express = require('express')
const { httpError } = require('../../store/fileSystem')
const { route } = require('../sendError')
const { startUpload, cancelUpload } = require('../uploads')

const router = express.Router()

router.post('/uploads', express.json(), route(async (req, res) => {
  if (!req.is('application/json')) throw httpError(415, 'Expected application/json')
  if (req.body?.root !== undefined) throw httpError(400, 'Named roots are not supported')
  const uploadId = await startUpload(req.body || {})
  if (res.destroyed) return cancelUpload(uploadId)
  res.status(201).json({ uploadId })
}))

module.exports = router
