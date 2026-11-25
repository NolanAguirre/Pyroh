const config = require('../config')
const { listRules, events, argumentTypes } = require('../prompt/automations')

const listPromptAutomations = (_req, res) => {
  try {
    return res.set('Cache-Control', 'no-store').json({ rules: listRules(config.writeDir), events, argumentTypes })
  } catch (error) {
    return res.status(400).json({ error: error.message || String(error) })
  }
}

module.exports = listPromptAutomations
