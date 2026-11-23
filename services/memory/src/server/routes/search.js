const express = require('express')
const store = require('../../store')

const router = express.Router()

router.post('/search', express.json({ limit: '32kb' }), async (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  try {
    const memories = await store.searchMemories(req.body)
    res.json({ memories })
  } catch (err) {
    next(err)
  }
})

module.exports = router
