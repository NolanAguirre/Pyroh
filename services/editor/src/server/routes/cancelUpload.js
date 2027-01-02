const express = require('express')
const { route } = require('../sendError')
const { cancelUpload } = require('../uploads')

const router = express.Router()

router.delete('/uploads/:uploadId', route(async (req, res) => {
  await cancelUpload(req.params.uploadId)
  res.status(204).end()
}))

module.exports = router
