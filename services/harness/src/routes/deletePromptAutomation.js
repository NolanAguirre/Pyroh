const config = require('../config')
const { deleteRule } = require('../prompt/automations')

const deletePromptAutomation = (req, res) => {
  try {
    deleteRule(req.params.id, config.writeDir)
    return res.json({ ok: true })
  } catch (error) {
    return res.status(400).json({ error: error.message || String(error) })
  }
}

module.exports = deletePromptAutomation
