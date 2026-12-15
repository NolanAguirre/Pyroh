import { failure, requireUuid } from './errors.js'

const fields = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'total']
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null
const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {}
const sum = values => values.every(value => value !== null) ? count(values.reduce((total, value) => total + value, 0)) : null
const describe = values => ({ ...values, status: fields.every(key => values[key] !== null) ? 'known' : fields.every(key => values[key] === null) ? 'unknown' : 'partial', unknown: fields.filter(key => values[key] === null) })

// Cache reads/writes are input subsets. Reasoning is an output subset.
export const normalizeUsage = value => {
  const usage = object(value)
  const input = count(usage.input_tokens)
  const output = count(usage.output_tokens)
  const writes = object(usage.input_tokens_details?.cache_write_tokens_details)
  return describe({
    input,
    output,
    cacheRead: count(usage.input_tokens_details?.cached_tokens),
    cacheWrite: count(usage.input_tokens_details?.cache_write_tokens) ?? count(usage.input_tokens_details?.cache_creation_tokens) ?? (Object.keys(writes).length ? sum([count(writes.ttl_30m_tokens), count(writes.ttl_12h_tokens)]) : null),
    reasoning: count(usage.output_tokens_details?.reasoning_tokens),
    total: sum([input, output]) ?? count(usage.total_tokens)
  })
}

const sumUsage = usages => describe(Object.fromEntries(fields.map(key => [key, sum(usages.map(usage => usage[key]))])))
const unknownUsage = () => normalizeUsage(null)
const timestamp = value => {
  if (value === null || value === undefined || value === '') return null
  const time = typeof value === 'number' ? value * 1000 : Date.parse(value)
  return Number.isFinite(time) && time > 0 && time <= 8640000000000000 ? new Date(time).toISOString() : null
}

const requestsFor = message => {
  const raw = object(message.provider_response)
  const rounds = Array.isArray(raw.tool_rounds) ? raw.tool_rounds.filter(value => value && typeof value === 'object') : []
  const requests = [...rounds]
  if (raw.id || raw.usage) {
    const index = raw.id ? requests.findIndex(request => request.id === raw.id) : -1
    if (index >= 0) requests[index] = { ...requests[index], ...raw, completed_at: raw.completed_at ?? requests[index].completed_at }
    else requests.push(raw)
  }
  return requests
}

const parentUsageFor = message => {
  const raw = object(message.provider_response)
  // Claude's terminal result already includes all internal requests, once.
  if (raw.usage_scope === 'turn') return normalizeUsage(message.usage ?? raw.usage)
  if (Array.isArray(raw.tool_rounds) && raw.tool_rounds.length) {
    const requests = requestsFor(message)
    const usages = requests.map(request => normalizeUsage(request.usage))
    // A later interrupted request can consume tokens absent from the stored rounds.
    if (!['completed', 'incomplete'].includes(message.status) && !['failed', 'incomplete'].includes(requests.at(-1)?.status)) usages.push(unknownUsage())
    return sumUsage(usages)
  }
  return normalizeUsage(message.usage ?? raw.usage)
}

// Child requests count toward usage but have their own context windows.
const usageFor = message => {
  const children = message.provider_response?.subagents || []
  return sumUsage([parentUsageFor(message), ...children.map(child => normalizeUsage(child.usage))])
}

const contextRequestsFor = message => {
  const raw = object(message.provider_response)
  const claude = raw.provider === 'claude' || String(raw.model || raw.request_context?.model || '').startsWith('claude:') || String(raw.id || '').startsWith('claude_')
  if (!claude) return requestsFor(message)
  // CLI result usage covers the whole turn, including internal tool requests.
  // Older turns did not retain per-request measurements and cannot supply context.
  return Array.isArray(raw.context_requests) && raw.context_requests.length
    ? raw.context_requests.filter(value => value && typeof value === 'object')
    : [{ context_unavailable: true }]
}

const latestContext = candidates => {
  for (const candidate of [...candidates].reverse()) {
    const { request } = candidate
    if (request.context_unavailable) return null
    if (['completed', 'incomplete'].includes(request.status) && count(request.usage?.input_tokens) !== null && count(request.usage?.output_tokens) !== null) return candidate
  }
  return null
}

const resolveWindow = (model, metadata) => {
  if (!metadata || metadata.model !== model || !['provider', 'catalog', 'official'].includes(metadata.source)) return { limit: null, limitSource: null }
  if (metadata.source === 'official' && !/^https:\/\/(developers|platform)\.openai\.com\//.test(metadata.url || '')) return { limit: null, limitSource: null }
  const limit = count(metadata.contextWindow)
  return { limit: limit > 0 ? limit : null, limitSource: limit > 0 ? metadata.source : null }
}

// inheritedMessageIds contains LOCAL copied message IDs, including copies of copies.
// Set inheritanceKnown:false when fork lineage cannot classify every local message.
// modelMetadata is trusted server metadata for an exact model ID, never a UI guess.
export const summarizeConversationUsage = ({ conversation, messages = [], inheritedMessageIds = [], inheritanceKnown = true, modelMetadata = null }) => {
  const inheritedIds = new Set(inheritedMessageIds)
  const inherited = messages.filter(message => inheritedIds.has(message.id) || message.source_message_id)
  const own = messages.filter(message => !inheritedIds.has(message.id) && !message.source_message_id)
  const assistant = messages.filter(message => message.role === 'assistant')
  const branch = own.filter(message => message.role === 'assistant')
  const inheritedAssistant = inherited.filter(message => message.role === 'assistant')
  const candidates = assistant.flatMap(message => requestsFor(message).map(request => ({ message, request })))
  const completed = candidates.filter(({ request }) => request.status === 'completed')
  const contextCandidates = assistant.flatMap(message => contextRequestsFor(message).map(request => ({ message, request })))
  const latest = contextCandidates.at(-1)
  const measured = latestContext(contextCandidates)
  const model = measured?.request.model || conversation.model
  const providerWindow = count(measured?.request.context_window)
  const window = providerWindow > 0 ? { limit: providerWindow, limitSource: 'provider' } : resolveWindow(model, modelMetadata)
  const used = measured ? sum([count(measured.request.usage.input_tokens), count(measured.request.usage.output_tokens)]) : null
  const dated = completed.map(({ request }) => ({
    at: timestamp(request.completed_at) || timestamp(request.created_at),
    source: timestamp(request.completed_at) ? 'provider_completed_at' : 'provider_created_at'
  })).filter(value => value.at).sort((left, right) => right.at.localeCompare(left.at))
  const lastActivity = dated[0]
  const stale = Boolean(measured && (measured !== latest || assistant.at(-1)?.id !== measured.message.id || inheritedIds.has(measured.message.id) || measured.message.source_message_id))
  return {
    conversationId: conversation.id,
    model,
    usage: inheritanceKnown ? sumUsage(branch.map(usageFor)) : unknownUsage(),
    inheritedUsage: inheritanceKnown ? sumUsage(inheritedAssistant.map(usageFor)) : unknownUsage(),
    inheritedTranscript: { tokens: inherited.length || !inheritanceKnown ? null : 0, status: inherited.length || !inheritanceKnown ? 'unknown' : 'known', messageCount: inheritanceKnown ? inherited.length : null },
    inheritance: { status: inheritanceKnown ? 'known' : 'unknown', messageCount: inheritanceKnown ? inherited.length : null },
    context: {
      used,
      ...window,
      remaining: used !== null && window.limit !== null ? Math.max(0, window.limit - used) : null,
      percent: used !== null && window.limit !== null ? used / window.limit * 100 : null,
      status: used === null ? 'unknown' : 'estimate',
      basis: measured ? 'latest_provider_request' : null,
      basedOnPreviousRequest: stale,
      responseId: measured?.request.id || null
    },
    cache: {
      status: 'unknown',
      lastActivityAt: lastActivity?.at || null,
      activitySource: lastActivity?.source || null,
      activityBasis: lastActivity ? 'last_known_completed_request' : null
    }
  }
}

// One ownership-scoped batch query. Project usage metadata only, never transcript/output.
// Optional callbacks are called ONCE per batch and return Map<conversationId, value>:
// getInheritance(accountId, rows) => { messageIds: iterable, complete: boolean }
// getModelMetadata(accountId, rows) => { model, contextWindow, source, url? }
export const createUsage = (pool, { getInheritance, getModelMetadata } = {}) => {
  const summaries = async (accountId, ids) => {
    if (!ids.length) return new Map()
    const uniqueIds = [...new Set(ids)]
    uniqueIds.forEach(requireUuid)
    const result = await pool.query(`
      SELECT TO_JSONB(c) AS conversation,
        m.id, m.role, m.status, m.usage,
        TO_JSONB(m)->>'source_message_id' AS source_message_id,
        JSONB_BUILD_OBJECT(
          'id', p.raw->'id', 'status', p.raw->'status', 'model', p.raw->'model',
          'provider', COALESCE(m.provider_response->'provider', p.raw->'provider'),
          'request_context', JSONB_BUILD_OBJECT('model', COALESCE(m.provider_response->'request_context'->'model', p.raw->'request_context'->'model')),
          'context_requests', COALESCE(m.provider_response->'context_requests', p.raw->'context_requests'),
          'created_at', p.raw->'created_at', 'completed_at', p.raw->'completed_at',
          'context_window', p.raw->'context_window', 'usage', p.raw->'usage',
          'usage_scope', COALESCE(m.provider_response->'usage_scope', p.raw->'usage_scope'),
          'subagents', (
            SELECT JSONB_AGG(JSONB_BUILD_OBJECT('usage', child.value->'usage'))
            FROM JSONB_ARRAY_ELEMENTS(CASE
              WHEN JSONB_TYPEOF(m.provider_response->'subagents') = 'array' THEN m.provider_response->'subagents'
              ELSE '[]'::JSONB END) AS child(value)
          ),
          'tool_rounds', (
            SELECT JSONB_AGG(JSONB_BUILD_OBJECT(
              'id', r.value->'id', 'status', r.value->'status', 'model', r.value->'model',
              'created_at', r.value->'created_at', 'completed_at', r.value->'completed_at',
              'usage', r.value->'usage'
            ) ORDER BY r.ordinality)
            FROM JSONB_ARRAY_ELEMENTS(CASE
              WHEN JSONB_TYPEOF(m.provider_response->'tool_rounds') = 'array' THEN m.provider_response->'tool_rounds'
              WHEN JSONB_TYPEOF(p.raw->'tool_rounds') = 'array' THEN p.raw->'tool_rounds'
              ELSE '[]'::JSONB END) WITH ORDINALITY AS r(value, ordinality)
          )
        ) AS provider_response
      FROM chatgpt.conversations AS c
      LEFT JOIN chatgpt.messages AS m ON m.conversation_id = c.id AND NOT m.deleted
      LEFT JOIN LATERAL (
        SELECT COALESCE(m.provider_response->'body'->'response', m.provider_response->'body', m.provider_response->'response', m.provider_response) AS raw
      ) AS p ON TRUE
      WHERE c.account_id = $1 AND c.id = ANY($2::UUID[]) AND NOT c.deleted
      ORDER BY c.id, m.sequence
    `, [accountId, uniqueIds])
    const groups = new Map()
    for (const row of result.rows) {
      const id = row.conversation.id
      if (!groups.has(id)) groups.set(id, { conversation: row.conversation, messages: [] })
      if (row.id) groups.get(id).messages.push(row)
    }
    const conversations = [...groups.values()].map(group => group.conversation)
    const [inheritance, metadata] = await Promise.all([
      getInheritance ? getInheritance(accountId, conversations) : new Map(),
      getModelMetadata ? getModelMetadata(accountId, conversations) : new Map()
    ])
    return new Map([...groups].map(([id, group]) => {
      const lineage = inheritance?.get(id)
      const forked = Boolean(group.conversation.forked_from_id || group.conversation.parent_conversation_id || group.conversation.source_conversation_id || group.conversation.forked_from_conversation_id)
      const marked = group.messages.some(message => message.source_message_id)
      return [id, summarizeConversationUsage({
        ...group,
        inheritedMessageIds: lineage?.messageIds || [],
        inheritanceKnown: lineage ? lineage.complete === true : !forked || marked,
        modelMetadata: metadata?.get(id)
      })]
    }))
  }
  const detail = async (accountId, id) => {
    requireUuid(id)
    const result = await summaries(accountId, [id])
    if (!result.has(id)) throw failure(404, 'Conversation not found')
    return result.get(id)
  }
  const attachSummaries = async (accountId, conversations) => {
    const metrics = await summaries(accountId, conversations.map(conversation => conversation.id))
    return conversations.filter(conversation => metrics.has(conversation.id)).map(conversation => ({ ...conversation, metrics: metrics.get(conversation.id) }))
  }
  return { detail, attachSummaries }
}
