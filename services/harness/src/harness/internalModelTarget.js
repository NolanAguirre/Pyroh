const config = require('../config')
const sessionStore = require('../store/sessionStore')
const sessionLock = require('../store/sessionLock')
const { assertThread } = require('./internalAgentDelivery')

const resolveInternalModelTarget = (id, workspace) => require('../store/modelSettings').resolveModelSetting(id, {
  workspace, mode: 'ask', writeDir: config.writeDir,
})

// Call only after recovery under the session lease, immediately before launch.
const applyInternalModelTarget = (session, target) => {
  if (!sessionLock.holds(session.id, config.writeDir)) throw new Error('Internal model changes require the session lock')
  if (['running', 'awaiting_input', 'subagent', 'queued'].includes(session.status)) {
    throw Object.assign(new Error('Internal session is busy'), { status: 409 })
  }
  require('./internalReadOnly').assertMode({ ...session, provider: target.provider }, 'ask')
  if (['session-summarizer', 'harness-briefing', 'harness-briefing-prune'].includes(session.internalRole)) {
    assertThread(session)
    if (session.providerAgentId && session.provider !== target.provider) {
      throw new Error('Changing the internal provider would lose its persistent conversation. Restore the previous provider setting to continue without replaying history.')
    }
  }
  return sessionStore.updateSession(session.id, {
    provider: target.provider,
    model: target.model,
    codex: target.codex ?? null,
    grok: target.grok ?? null,
    claude: target.claude ?? null,
    mode: 'ask',
    ...(session.model !== target.model ? { providerConfiguration: null } : {}),
    ...(session.provider !== target.provider ? {
      providerAgentId: null,
      providerConfiguration: null,
      providerUsage: null,
      promptInclusions: null,
      context: null,
      forkHistorySeed: null,
      claudePermissions: null,
      cacheConfiguration: null,
    } : {}),
  }, config.writeDir)
}

module.exports = { resolveInternalModelTarget, applyInternalModelTarget }
