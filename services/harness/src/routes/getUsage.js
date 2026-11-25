const { getUsage } = require('../usage')
const { parseRange } = require('../usage/common')

const getUsageRoute = async (req, res) => {
  res.set('Cache-Control', 'no-store')
  let range
  try {
    range = parseRange(req.query.start, req.query.end)
    if (req.query.refresh !== undefined && !['true', 'false'].includes(req.query.refresh)) {
      return res.status(400).json({ error: 'refresh must be true or false' })
    }
  } catch {
    return res.status(400).json({ error: 'Choose valid UTC dates, ending no later than today, spanning at most 366 days.' })
  }
  try {
    return res.json(await getUsage(range, req.query.refresh === 'true'))
  } catch {
    return res.status(503).json({ error: 'Usage is temporarily unavailable. Try again later.' })
  }
}

module.exports = getUsageRoute
