const delegation = require('../../harness/src/harness/delegation')
const { waitForChange } = require('../../harness/src/harness/lifecycleWait')
const paths = require('../../harness/src/store/paths')

const pending = new Map()
let stopping = false

// A long-running tool can outlive the turn or the credential that started it.
const withActiveTurn = async (context, assertActive, execute, requestSignal) => {
  if (stopping) throw new Error('Harness MCP is shutting down')
  requestSignal?.throwIfAborted()
  assertActive()
  const { sessionId, runId } = context
  const controller = new AbortController()
  const { signal } = controller
  const disconnect = () => controller.abort(requestSignal.reason)
  requestSignal?.addEventListener('abort', disconnect, { once: true })
  const watching = waitForChange({
    files: [paths.sessionFile(sessionId), paths.runFile(sessionId, runId), paths.daemonPid(sessionId),
      ...delegation.credentialFiles(context)], signal,
  }, () => {
    if (signal.aborted) return true
    assertActive()
  }).catch(error => controller.abort(error))
  try {
    const result = execute(signal)
    pending.set(controller, result)
    return await result
  } finally {
    pending.delete(controller)
    requestSignal?.removeEventListener('abort', disconnect)
    controller.abort()
    await watching
  }
}

const stopActiveTurns = async () => {
  stopping = true
  for (const controller of pending.keys()) controller.abort()
  await Promise.allSettled(pending.values())
}

module.exports = { withActiveTurn, stopActiveTurns }
