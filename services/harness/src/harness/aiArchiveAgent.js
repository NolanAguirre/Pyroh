const config = require('../config')
const { agentPrompt } = require('../prompt/provenance')
const sessions = require('../store/sessionStore')
const workspaces = require('../store/workspaceStore')
const { archiveDecisionPrompt, parseArchiveDecision } = require('./archiveDecision')
const { resolveInternalModelTarget } = require('./internalModelTarget')
const { awaitTurn } = require('./sessionTurn')
const harness = require('./Harness')

const TIMEOUT_MS = 60000

const archiveTarget = () => {
  const workspace = workspaces.ensureSystemWorkspace(config.writeDir)
  return { workspaceId: workspace.id, ...resolveInternalModelTarget('harness:ai-archive', workspace) }
}

const requestDecision = async (prompt, target) => {
  const session = sessions.createSession({ ...target, aiArchive: true }, config.writeDir)
  try {
    const run = harness.spawnRun(session.id, 'run', {
      mode: 'ask', prompt, promptProvenance: agentPrompt(prompt, 'AI archive decision'),
      delegationEligible: false,
    })
    const answer = await awaitTurn({
      sessionId: session.id, runId: run.id, label: 'AI archive', startedAt: run.startedAt,
      deadline: run.startedAt + TIMEOUT_MS, check: () => {}, fail: message => new Error(message),
      maxAnswer: Infinity,
    })
    return parseArchiveDecision(answer)
  } finally {
    // The daemon archives on exit. Cover launch failures and timeouts here too.
    const current = sessions.loadSession(session.id, config.writeDir)
    try {
      if (['running', 'awaiting_input'].includes(current?.status)) harness.stop(session.id)
    } finally {
      if (!current?.archived) sessions.updateSession(session.id, { archived: true }, config.writeDir)
    }
  }
}

const evaluateArchive = async (conversation, target) => {
  const prompt = archiveDecisionPrompt(conversation)
  try {
    return await requestDecision(prompt, target)
  } catch (error) {
    if (!/disconnected|network request failed|ECONNRESET|socket hang up/i.test(error.message)) throw error
    return requestDecision(prompt, target)
  }
}

module.exports = { archiveTarget, evaluateArchive }
