const briefing = require('../harness/briefing')

const requestBriefing = (_req, res) => {
  const state = briefing.request()
  res.set('Cache-Control', 'no-store').status(state.pending ? 202 : 200).json(state)
}

module.exports = requestBriefing
