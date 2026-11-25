const assistant = require('../harness/kanbanAssistant')

const getKanbanAssistant = (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(assistant.get(req.params.id))
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message })
  }
}

module.exports = getKanbanAssistant
