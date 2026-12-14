const tokenFields = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null
const sum = values => values.every(value => value !== null) ? count(values.reduce((total, value) => total + value, 0)) : null

export const normalizeClaudeUsage = value => {
  if (!value || typeof value !== 'object') return null
  const cached = count(value.cache_read_input_tokens)
  const created = count(value.cache_creation_input_tokens)
  const input = sum([count(value.input_tokens), cached, created])
  const output = count(value.output_tokens)
  return { input_tokens: input, output_tokens: output, total_tokens: sum([input, output]), input_tokens_details: { cached_tokens: cached, cache_write_tokens: created } }
}

export const createClaudeContextUsage = model => {
  const records = new Map()
  let active = null
  const recordFor = message => {
    const id = typeof message?.id === 'string' && message.id ? message.id : null
    const key = id || Symbol()
    if (!records.has(key)) records.set(key, { id, model, status: 'in_progress', usage: {}, stopReason: null, stopped: false, rejected: false })
    return records.get(key)
  }
  const merge = (record, usage) => {
    for (const key of tokenFields) {
      // Delta counts are cumulative for this message. Null means no new count.
      if (usage?.[key] !== null && usage?.[key] !== undefined) record.usage[key] = count(usage[key])
    }
  }
  const complete = record => {
    if (record.rejected || !record.id || !record.stopReason) return
    record.status = record.stopReason === 'max_tokens' ? 'incomplete' : 'completed'
  }
  const observe = event => {
    if (event.type === 'stream_event') {
      const partial = event.event
      if (partial?.type === 'message_start') {
        active = recordFor(partial.message)
        if (!active.stopped) merge(active, partial.message?.usage)
        return true
      }
      if (partial?.type === 'message_delta' && active && !active.stopped) {
        merge(active, partial.usage)
        if (typeof partial.delta?.stop_reason === 'string') active.stopReason = partial.delta.stop_reason
        return true
      }
      if (partial?.type === 'message_stop' && active) {
        active.stopped = true
        complete(active)
        active = null
        return true
      }
      return false
    }
    if (event.type !== 'assistant') return false
    const message = event.message
    const record = recordFor(message)
    if (event.error || event.isApiErrorMessage) {
      // CLI error messages can contain synthetic zero usage.
      record.rejected = true
      record.status = 'failed'
      record.usage = {}
      return true
    }
    // Assistant frames may be emitted once per content block with the same ID.
    // Only a finished message can replace a snapshot, never an early block.
    if ((!record.stopped || !record.stopReason) && typeof message?.stop_reason === 'string') {
      merge(record, message.usage)
      record.stopReason = message.stop_reason
      complete(record)
    }
    return true
  }
  const finish = status => {
    for (const record of records.values()) {
      if (record.status === 'in_progress') record.status = status === 'failed' ? 'failed' : 'interrupted'
    }
    active = null
  }
  const snapshots = () => [...records.values()].map(record => ({
    id: record.id,
    model: record.model,
    status: record.status,
    usage: record.id && !record.rejected ? normalizeClaudeUsage(record.usage) : null
  }))
  return { observe, finish, snapshots }
}
