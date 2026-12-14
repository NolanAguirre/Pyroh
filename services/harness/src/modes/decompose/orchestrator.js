const { runWorkflowDaemon } = require('../../harness/workflowDaemon')

const runDecomposeDaemon = ({ sessionId, resume = false }) =>
  runWorkflowDaemon({ sessionId, mode: 'decompose', resume })

module.exports = { runDecomposeDaemon }
