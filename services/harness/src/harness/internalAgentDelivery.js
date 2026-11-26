const sessionStore = require('../store/sessionStore')
const eventLog = require('../store/eventLog')

const assertThread = (session, expected = session.internalThread) => {
  if (expected && (session.provider !== expected.provider ||
    !expected.providerAgentId || session.providerAgentId !== expected.providerAgentId)) {
    throw new Error('Persistent internal conversation is missing or changed. Restore its saved provider thread to continue without replaying history.')
  }
}

const prepareDelivery = (session, run, writeDir) => sessionStore.updateRun(session.id, run.id, {
  internalDelivery: { status: 'prepared', provider: session.provider, providerAgentId: session.providerAgentId },
}, writeDir)

const deliveryReceipt = (session, run, writeDir, offset = 0) => {
  const receipt = run.internalDelivery
  const accepted = receipt?.status === 'accepted' || run.status === 'completed' ||
    typeof run.result === 'string' && Boolean(run.result.trim()) ||
    eventLog.readFrom(session.id, offset, writeDir).events.some(event =>
      event.runId === run.id && ['text', 'thinking', 'reasoning', 'tool_call', 'question'].includes(event.type))
  return {
    status: accepted ? 'accepted' : receipt?.status === 'prepared' ||
      !receipt && !run.pid && !run.providerAgentId && !run.providerRunId ? 'unsent' : 'uncertain',
    provider: receipt?.provider || session.provider,
    providerAgentId: receipt?.providerAgentId || run.providerAgentId,
  }
}

module.exports = { assertThread, prepareDelivery, deliveryReceipt }
