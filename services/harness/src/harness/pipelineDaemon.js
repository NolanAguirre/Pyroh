const { createWorkflow } = require('../plugins/decompose/workflow')
const helpers = require('../plugins/decompose/pipeline')

// Legacy pipeline declarations use the plugin's phase scheduler. The shared
// workflow daemon must select this adapter before running the generic lifecycle.
const workflowFor = (entry) => entry.workflow || createWorkflow(entry.pipeline, { modelSetting: entry.modelSetting })

const runPipelineDaemon = (options) => {
  const registry = require('../registry')
  const session = require('../store/sessionStore').loadSession(options.sessionId, require('../config').writeDir)
  const entry = registry.requireMode(registry.sessionWorkspace(session), options.mode, { provider: session?.provider })
  if (!entry.workflow) {
    throw new Error('Legacy pipelines require workflowDaemon to select pipelineDaemon.workflowFor(entry)')
  }
  return require('./workflowDaemon').runWorkflowDaemon(options)
}

module.exports = { runPipelineDaemon, workflowFor, ...helpers }
