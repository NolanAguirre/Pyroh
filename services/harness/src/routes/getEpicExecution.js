const scheduler = require('../harness/epicScheduler')

const getEpicExecution = (req, res) => {
  const execution = scheduler.get(req.params.id)
  if (!execution) return res.status(404).json({ error: 'Epic execution not found' })
  res.set('Cache-Control', 'no-store').json({ execution })
}

module.exports = getEpicExecution
