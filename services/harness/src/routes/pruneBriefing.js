const briefing = require('../harness/briefing')

const pruneBriefing = (_req, res) => {
  const state = briefing.requestPrune()
  res.set('Cache-Control', 'no-store').status(state.prune?.status === 'pending' ? 202 : 200).json(state)
}

module.exports = pruneBriefing
