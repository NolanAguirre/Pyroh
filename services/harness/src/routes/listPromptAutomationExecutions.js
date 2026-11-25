const config = require('../config')

const listPromptAutomationExecutions = async (req, res) => {
  try {
    const executions = await require('../store/promptAutomations').listExecutions({ sessionId: req.query.sessionId, limit: req.query.limit }, config.writeDir)
    return res.set('Cache-Control', 'no-store').json({ executions })
  } catch (error) {
    return res.status(400).json({ error: error.message || String(error) })
  }
}

module.exports = listPromptAutomationExecutions
