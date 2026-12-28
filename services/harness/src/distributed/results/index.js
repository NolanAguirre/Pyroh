const { load } = require('../flag')
const { demand } = require('../content/manifest')
const { publishResults } = require('./export')
const { save, withReceipt, unfinished } = require('./receipts')
const { locate, markPending, project, description } = require('./shadow')
const { readResult } = require('./read')
const { recover, suppress, acknowledge, receiveDelivery } = require('./delivery')

const ingest = (event, context) => {
  demand(context.ownerPeerId === event.owner.peerId && context.sessionId === event.target.sessionId &&
    context.eventId === event.id, 'Mismatched result source', 'wrong_owner')
  return resume(event, false)
}

const resume = async (event, localOnly) => {
  const { storage } = load('runtime').services()
  storage.preparePeerEvent(event)
  return withReceipt(event, async receipt => {
    if (!receipt.local) save(receipt, { local: locate(event) })
    if (receipt.phase === 'content_pending') {
      const { unavailable } = markPending(receipt)
      if (unavailable && !receipt.unavailable) save(receipt, { unavailable })
      const content = load('content')
      const transfer = storage.getTransfer(event.payload.content.manifestId)
      if (transfer?.state !== 'complete') {
        if (localOnly) return false
        await content.pullResultContent(event)
      }
      storage.preparePeerEvent(event)
      content.withResultContent(event, () => save(receipt, { phase: 'content_saved', reason: 'projection_pending' }))
    }
    if (receipt.phase === 'content_saved') {
      const fields = await readResult(event)
      storage.preparePeerEvent(event)
      const result = receipt.unavailable ? { unavailable: receipt.unavailable } : project(receipt, fields)
      if (result.unavailable) suppress(receipt, result.unavailable)
      else save(receipt, { phase: 'recovering', reason: 'parent_busy', nativeResultId: result.nativeResultId })
    }
    if (receipt.phase === 'recovering') await recover(receipt)
    // Busy parents and incomplete batches remain discoverable independently
    // of the application cursor, so later events can still be applied.
    return true
  })
}

const step = async () => {
  await publishResults()
  for (const pending of unfinished()) {
    try {
      // Repair a crash on either side of the content_saved marker even
      // while offline. Only peer dispatch performs HTTPS or moves cursors.
      if (['content_pending', 'content_saved'].includes(pending.phase)) {
        const { storage } = load('runtime').services()
        if (pending.phase === 'content_pending' &&
            storage.getTransfer(pending.event.payload.content.manifestId)?.state !== 'complete') continue
        await resume(pending.event, true)
        continue
      }
      await withReceipt(pending.event, async receipt => {
        if (receipt.phase === 'recovering') await recover(receipt)
        if (receipt.phase === 'ack_pending') acknowledge(receipt)
      })
    } catch (error) {
      if (error.code !== 'LOCK_BUSY') process.stderr.write('distributed result recovery deferred\n')
    }
  }
}

const register = peers => {
  peers.registerHandler('event:completion', ingest)
  peers.registerHandler('event:parent_delivery', receiveDelivery)
}

module.exports = { register, step, description }
