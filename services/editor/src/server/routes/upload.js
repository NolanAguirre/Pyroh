const express = require('express')
const multer = require('multer')
const fileSystem = require('../../store/fileSystem')
const { route } = require('../sendError')
const { MAX_FILE_BYTES, MAX_FILES } = require('../uploadLimits')

const router = express.Router()

const parseUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES },
  defParamCharset: 'utf8',
}).array('files', MAX_FILES)

const httpError = (httpStatus, message) => Object.assign(new Error(message), { httpStatus })

const receive = (req, res) => new Promise((resolve, reject) => {
  parseUpload(req, res, (err) => {
    if (!err) return resolve()
    if (err.name !== 'MulterError') return reject(err)
    reject(httpError(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, err.message))
  })
})

// POST /api/editor/upload  multipart: root|workspace, path (target dir), files[]
router.post('/upload', route(async (req, res) => {
  await receive(req, res)
  const body = req.body || {}
  res.status(201).json(await fileSystem.uploadFiles({
    workspace: body.workspace,
    rootName: body.root,
    path: body.path,
    files: req.files,
  }))
}))

module.exports = router
