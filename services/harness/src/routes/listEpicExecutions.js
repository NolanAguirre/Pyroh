const scheduler = require('../harness/epicScheduler')

const listEpicExecutions = (req, res) => {
  res.set('Cache-Control', 'no-store').json({ executions: scheduler.list(req.query.workspaceId) })
}

module.exports = listEpicExecutions
