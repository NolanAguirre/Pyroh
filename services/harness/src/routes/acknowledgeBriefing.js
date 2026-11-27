const briefing = require('../harness/briefing')

const acknowledgeBriefing = (req, res) => {
  try {
    if (!req.is('application/json')) return res.status(415).json({ error: 'application/json is required' })
    res.set('Cache-Control', 'no-store').json(briefing.acknowledge(req.body))
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || String(err) })
  }
}

module.exports = acknowledgeBriefing
