const scheduler = require('../harness/epicScheduler')

const controlEpicExecution = async (req, res) => {
  const execution = await scheduler.control(req.params.id, req.body.action)
  res.json({ execution: scheduler.get(execution.id) })
  scheduler.pump().catch(error => process.stderr.write(`epic scheduling: ${error.message}\n`))
}

module.exports = controlEpicExecution
