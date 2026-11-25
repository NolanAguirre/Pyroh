const assistant = require('../harness/kanbanAssistant')

const requestKanbanAssistant = async (req, res) => {
  try {
    const state = await assistant.request(req.body)
    res.set('Cache-Control', 'no-store').status(state.status === 'running' ? 202 : 200).json(state)
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message })
  }
}

module.exports = requestKanbanAssistant
