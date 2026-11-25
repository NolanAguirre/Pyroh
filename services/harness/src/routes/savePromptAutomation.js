const config = require('../config')
const { saveRule } = require('../prompt/automations')

const savePromptAutomation = (req, res) => {
  try {
    return res.json({ rule: saveRule(req.params.id, req.body, config.writeDir) })
  } catch (error) {
    return res.status(400).json({ error: error.message || String(error) })
  }
}

module.exports = savePromptAutomation
