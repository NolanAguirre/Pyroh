const { requestWorkspace } = require('../store/mcpRegistry')

const respond = handler => (req, res) => {
  try { res.set('Cache-Control', 'no-store').json(handler(requestWorkspace(req), req)) }
  catch (error) { res.status(error.status || 400).json({ error: error.message }) }
}

module.exports = { respond }
