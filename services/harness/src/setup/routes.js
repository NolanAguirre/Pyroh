const express = require('express')
const setup = require('./settings')

const router = express.Router()

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store')
  const fetchSite = req.get('Sec-Fetch-Site')
  if (req.method !== 'GET' && fetchSite && !['same-origin', 'none'].includes(fetchSite)) {
    return res.status(403).json({ error: 'Open Setup in the Harness popup to change settings.' })
  }
  if (['POST', 'PATCH'].includes(req.method) && !req.is('application/json')) {
    return res.status(415).json({ error: 'Setup changes require JSON.' })
  }
  next()
})

router.get('/', async (_req, res) => res.json(await setup.status()))
router.post('/initialize', async (_req, res) => res.json(await setup.initialize()))
router.patch('/', express.json({ limit: '256kb' }), async (req, res) => {
  res.json(await setup.save(req.body?.changes))
})

router.use((err, _req, res, _next) => {
  // Parser errors can contain fragments of submitted credentials.
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid setup JSON.' })
  res.status(err.status || 500).json({ error: err.message })
})

module.exports = router
