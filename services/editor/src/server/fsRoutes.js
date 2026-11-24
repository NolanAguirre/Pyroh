const express = require('express')
const fileSystem = require('../store/fileSystem')
const { messageFiles } = require('../store/messageFiles')
const { sendError, route } = require('./sendError')

const router = express.Router()

router.use(express.json({ limit: '16mb' }))

const bodyOf = (req) => (req.body && typeof req.body === 'object' ? req.body : {})

const noStore = (res) => res.set('Cache-Control', 'no-store')

router.post('/message-files', route(async (req, res) => {
  const { workspace, text } = bodyOf(req)
  noStore(res)
  res.json(await messageFiles({ workspace, text }))
}))

const scopeOf = (source) => ({ workspace: source.workspace, rootName: source.root })

router.get('/search', route(async (req, res) => {
  noStore(res)
  res.json(await fileSystem.search({ ...scopeOf(req.query), query: req.query.q }))
}))

router.get('/list', route(async (req, res) => {
  noStore(res)
  res.json(await fileSystem.listDir({ ...scopeOf(req.query), path: req.query.path }))
}))

router.get('/file', route(async (req, res) => {
  noStore(res)
  res.json(await fileSystem.readFile({ ...scopeOf(req.query), path: req.query.path }))
}))

router.get('/raw', route(async (req, res) => {
  const filePath = await fileSystem.mediaPath({ ...scopeOf(req.query), path: req.query.path })
  noStore(res)
  res.sendFile(filePath, { dotfiles: 'allow' }, (err) => {
    if (!err) return
    if (res.headersSent) console.error(err)
    else sendError(res, err)
  })
}))

router.put('/file', route(async (req, res) => {
  const body = bodyOf(req)
  const { path, content, mtime } = body
  res.json(await fileSystem.writeFile({ ...scopeOf(body), path, content, mtime }))
}))

router.post('/file', route(async (req, res) => {
  const body = bodyOf(req)
  res.status(201).json(await fileSystem.createFile({ ...scopeOf(body), path: body.path }))
}))

router.post('/dir', route(async (req, res) => {
  const body = bodyOf(req)
  res.status(201).json(await fileSystem.createDir({ ...scopeOf(body), path: body.path }))
}))

router.post('/rename', route(async (req, res) => {
  const body = bodyOf(req)
  const { from, to } = body
  res.json(await fileSystem.rename({ ...scopeOf(body), from, to }))
}))

router.delete('/', route(async (req, res) => {
  await fileSystem.remove({ ...scopeOf(req.query), path: req.query.path })
  res.status(204).end()
}))

module.exports = router
