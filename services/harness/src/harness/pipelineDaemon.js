const { createWorkflow } = require('../plugins/decompose/workflow')
const helpers = require('../plugins/decompose/pipeline')

// Legacy pipeline declarations use the plugin's phase scheduler. The shared
// workflow daemon must select this adapter before running the generic lifecycle.
const workflowFor = (entry) => {
  if (entry.workflow) return entry.workflow
  if (entry.pipeline) return createWorkflow(entry.pipeline, { modelSetting: entry.modelSetting })
  throw Object.assign(new Error(`${entry.id} is not a workflow`), { status: 400 })
}

const runPipelineDaemon = (options) => require('./workflowDaemon').runWorkflowDaemon(options)

module.exports = { runPipelineDaemon, workflowFor, ...helpers }
