const briefing = require('../harness/briefing')

const getBriefing = (_req, res) => {
  res.set('Cache-Control', 'no-store').json(briefing.get())
}

module.exports = getBriefing
