const { randomUUID } = require('node:crypto')
const { createClient, escapeLabel } = require('./client')

const LINEAR_API_KEY = process.env.LINEAR_API_KEY
const LINEAR_ACCESS_TOKEN = process.env.LINEAR_ACCESS_TOKEN
const LINEAR_TEAM_ID = process.env.LINEAR_TEAM_ID

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TYPES = new Set(['board', 'column', 'card', 'comment', 'reply', 'user', 'epic_row', 'attachment'])
const BLOCKER_FIELDS = new Set(['is_blocker', 'blocker_resolved', 'blocker_execution_id', 'blocker_reason'])
const normalize = value => String(value || '').trim().toLowerCase()
const reference = mapping => `Combine sync reference: ${mapping.owner}`
const indexKey = (type, id) => `linear:dependents:${type}:${id}`
const relation = (type, id) => id ? { type, id } : null
const own = (object, key) => Object.hasOwn(object, key) ? object[key] : undefined
const validUrl = value => {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.hostname === 'linear.app' && !url.username && !url.password && !url.search && !url.hash ? url.href : null
  } catch {
    return null
  }
}

const createManagedClient = credentials => {
  let sync
  const withAuthorization = async (post, signal) => {
    if (!sync) {
      const { createLinearSync } = await import('../../../credentials/src/adapters/linear/sync.js')
      sync = createLinearSync(credentials)
    }
    return sync.withAuthorization(post, signal)
  }
  return createClient({ withAuthorization })
}

const createLinearPlugin = (options = {}) => {
  const managed = Object.hasOwn(options, 'credentials')
  const credentials = options.credentials
  const binding = credentials?.accessToken !== undefined ? credentials.accessToken : credentials?.apiKey
  const apiKey = options.apiKey ?? LINEAR_API_KEY
  const accessToken = options.accessToken ?? LINEAR_ACCESS_TOKEN
  const teamId = options.teamId ?? LINEAR_TEAM_ID
  const boards = options.boards || {}
  const configuredTeams = [teamId, ...Object.values(boards).map(board => board?.teamId)].filter(Boolean)
  const disabledReason = options.enabled === false ? 'Linear integration explicitly disabled'
    : managed && options.enabled !== true ? 'Linear credential sync requires explicit enablement'
    : managed && (!credentials?.tokenPath || !binding) ? 'Linear requires a service identity and credential binding'
    : !managed && !apiKey && !accessToken ? 'Linear requires apiKey/accessToken or LINEAR_API_KEY/LINEAR_ACCESS_TOKEN'
      : !configuredTeams.length ? 'Linear requires a teamId fallback or boards with teamId UUIDs'
        : configuredTeams.some(id => !UUID.test(id)) ? 'Linear teamId values must be UUIDs'
          : null
  const client = managed
    ? createManagedClient(credentials)
    : createClient({ authorization: accessToken ? `Bearer ${accessToken}` : apiKey })
  // During staging legacy values remain redaction inputs only in managed mode.
  const secrets = [apiKey, accessToken].filter(value => typeof value === 'string' && value.length)
  const safe = value => secrets.reduce((text, secret) => text.split(secret).join('[redacted]'), String(value ?? ''))
  const label = value => escapeLabel(safe(value))
  // Serialize this instance's handlers so UUID reservations and relationship indexes cannot race.
  // The host must also retain its single-consumer lease across processes for this plugin scope.
  let pending = Promise.resolve()

  const processEvent = async (event, context) => {
    if (disabledReason) return
    if (context.signal?.aborted) throw new Error('Linear sync aborted')
    if (event.version !== 1 || !event.event_id) throw new Error('Linear received an unsupported event envelope')
    const receiptKey = `linear:event:${event.event_id}`
    if ((await context.state.get(receiptKey))?.completed) return
    const receipt = {
      eventId: event.event_id,
      position: event.position,
      transactionId: event.transaction_id,
      entityType: event.entity_type,
      entityId: event.entity_id,
      operation: event.operation,
      capturedAt: event.captured_at,
      completed: false
    }
    // The host retains the immutable event. Receipts preserve delivery identity even when
    // current source truth supersedes a stale payload or an intermediate edit/archive.
    await context.state.put(receiptKey, receipt)
    const synced = new Map()
    const active = new Set()
    const workflowStates = new Map()

    const checkAbort = () => {
      if (context.signal?.aborted) throw new Error('Linear sync aborted')
    }

    const get = async (type, id) => {
      checkAbort()
      return id ? context.source.get(type, id) : null
    }

    const list = async (type, filter) => {
      const nodes = []
      const seen = new Set()
      let after = null
      do {
        checkAbort()
        const page = await context.source.list(type, { filter, after, limit: 100 })
        if (!Array.isArray(page?.nodes) || page.next === undefined) throw new Error('Linear source pagination is invalid')
        nodes.push(...page.nodes)
        after = page.next
        if (after !== null) {
          const key = JSON.stringify(after)
          if (seen.has(key)) throw new Error('Linear source pagination did not advance')
          seen.add(key)
        }
      } while (after !== null)
      return nodes
    }

    const save = async (type, id, mapping, relations = []) => {
      checkAbort()
      const states = []
      const keys = new Set()
      for (const item of relations.filter(Boolean)) {
        const key = indexKey(item.type, item.id)
        if (keys.has(key)) continue
        keys.add(key)
        const entries = await context.state.get(key) || []
        if (!entries.some(entry => entry.type === type && entry.id === id)) {
          states.push({ key, value: [...entries, { type, id }] })
        }
      }
      // Historical membership is retained so cascaded deletes and moves remain recoverable.
      await context.checkpoint({ mappings: [{ entityType: type, entityId: id, value: mapping }], state: states })
      return mapping
    }

    const owned = (remote, mapping, type) => {
      const body = type === 'card' ? remote.description : remote.body
      if (remote.id !== mapping.id || !String(body || '').split('\n').some(line => line.trim() === reference(mapping))) {
        throw new Error('Linear ownership marker is missing or mismatched, refusing to adopt or modify this entity')
      }
      return remote
    }

    const remoteFor = async (type, mapping) => {
      const remote = await client.lookup(type === 'card' ? 'issue' : 'comment', mapping.id, context)
      return remote ? owned(remote, mapping, type) : null
    }

    const remove = async (type, id, existing) => {
      let mapping = existing || await context.mapping.get(type, id)
      if (!mapping || mapping.deleted) return mapping
      const remote = await remoteFor(type, mapping)
      mapping = await save(type, id, { ...mapping, deleting: true })
      // True source deletion uses issueDelete, never archive. Its normal trash retention
      // belongs to Linear. Missing owned entities are an idempotent deletion success.
      if (remote && !(type === 'card' && remote.trashed)) await client.mutate(type === 'card' ? 'issueDelete' : 'commentDelete', mapping.id, undefined, context)
      return save(type, id, { ...mapping, deleting: false, deleted: true, deletedEventId: event.event_id })
    }

    const reserve = async (type, id, existing, relations, placement = {}) => {
      if (existing) return save(type, id, { ...existing, ...placement }, relations)
      return save(type, id, {
        id: randomUUID(),
        owner: randomUUID(),
        phase: 'reserved',
        deleted: false,
        sourceId: id,
        sourceType: type,
        reservedEventId: event.event_id,
        ...placement
      }, relations)
    }

    const create = async (type, id, mapping, input) => {
      // Persist intent before sending. A retry always looks up this exact UUID and checks
      // its private ownership marker. It never searches by title or allocates a new UUID.
      const prepared = await save(type, id, { ...mapping, phase: 'creating' })
      let remote
      try {
        remote = await client.mutate(type === 'card' ? 'issueCreate' : 'commentCreate', undefined, { ...input, id: mapping.id }, context)
      } catch (error) {
        // An unexpected create identity must never cause another create on replay.
        if (error.unexpectedEntity) await save(type, id, { ...prepared, phase: 'identity-conflict' })
        throw error
      }
      return save(type, id, {
        ...prepared,
        phase: 'created',
        identifier: remote.identifier || null,
        url: validUrl(remote.url)
      })
    }

    const configuration = board => {
      const configured = own(boards, board.id) || own(boards, board.external_id) || {}
      const selectedTeam = configured.teamId || teamId
      if (!selectedTeam) return null
      if (!UUID.test(selectedTeam)) throw new Error('Linear teamId must be a UUID')
      return { teamId: selectedTeam.toLowerCase(), stateMap: { ...(options.stateMap || {}), ...(configured.stateMap || {}) } }
    }

    const stateFor = async (config, column) => {
      if (!workflowStates.has(config.teamId)) workflowStates.set(config.teamId, await client.states(config.teamId, context))
      const states = workflowStates.get(config.teamId)
      const explicit = own(config.stateMap, column.id) ?? own(config.stateMap, column.title)
      const value = explicit ?? column.title
      const matches = states.filter(state => normalize(state.id) === normalize(value) || normalize(state.name) === normalize(value))
      if (matches.length === 1) return matches[0].id
      if (matches.length > 1) throw new Error('Linear workflow state name is ambiguous, configure its UUID')
      if (explicit !== undefined) throw new Error('Linear configured workflow state was not found in the selected team')
      const type = own({ 'to do': 'unstarted', 'in progress': 'started', done: 'completed' }, normalize(column.title))
      if (!type) return undefined
      const candidates = states.filter(state => state.type === type).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
      if (!candidates.length) throw new Error('Linear team has no matching default workflow state')
      return candidates[0].id
    }

    const authorName = async record => {
      const author = record.data.author_id ? await get('user', record.data.author_id) : null
      return label(author?.data?.name || record.context?.author?.name || 'Unknown author')
    }

    const descriptionFor = async (record, column, board, mapping, parentMapping) => {
      const card = record.data
      const lines = [safe(card.description), '', '---', `Kind: ${card.epic ? 'Epic' : 'Task'}`, `Author: ${await authorName(record)}`, `Board: ${label(board.title)} (${label(board.id)})`, `Column: ${label(column.title)} (${label(column.id)})`]
      if (card.position !== undefined) lines.push(`Local position: ${label(card.position)}`)
      // Native subissues cascade on archive/delete. Flat issues preserve independently
      // active children, including children on other boards or Linear teams.
      if (card.parent_id) {
        const parent = await get('card', card.parent_id)
        const parentColumn = parent ? await get('column', parent.data.column_id) : null
        const parentBoard = parentColumn ? await get('board', parentColumn.data.board_id) : null
        const name = label(parent?.data?.title || card.parent_id)
        const url = !parentMapping?.deleted && validUrl(parentMapping?.url)
        lines.push(`Parent ${parent?.data?.epic ? 'epic' : 'card'}: ${url ? `[${name}](${url})` : name} (${label(card.parent_id)})`)
        if (parentBoard) lines.push(`Parent board: ${label(parentBoard.data.title)} (${label(parentBoard.data.id)})`)
      }
      if (card.epic) {
        const rows = await list('epic_row', { epic_id: card.id })
        // Linear has no per-board epic lanes. Preserve row placement as metadata instead.
        for (const row of rows.sort((a, b) => a.entity_id.localeCompare(b.entity_id))) {
          const rowBoard = await get('board', row.data.board_id)
          lines.push(`Epic row: ${label(rowBoard?.data?.title || row.data.board_id)} (${label(row.data.board_id)}), position ${label(row.data.position)}`)
        }
      }
      const attachments = await list('attachment', { card_id: card.id })
      const completed = attachments.filter(item => item.data.completed_at).sort((a, b) => a.entity_id.localeCompare(b.entity_id))
      if (completed.length) lines.push('', 'Attachments (metadata only):')
      // Never expose object keys, tokens, local paths or signed URLs, and never upload files.
      for (const item of completed) {
        const attachment = item.data
        const filename = String(attachment.filename || '').split(/[\\/]/).pop()
        lines.push(`- ${label(filename)} | ${label(attachment.content_type)} | ${label(attachment.size)} bytes`)
      }
      lines.push('', `Combine card: ${label(card.id)}`, reference(mapping))
      return lines.join('\n')
    }

    const syncCard = async id => {
      const key = `card:${id}`
      if (synced.has(key)) return synced.get(key)
      if (active.has(key)) throw new Error('Linear encountered a source parent cycle')
      active.add(key)
      try {
        const record = await get('card', id)
        let mapping = await context.mapping.get('card', id)
        if (!record) {
          const deleted = await remove('card', id, mapping)
          synced.set(key, deleted)
          return deleted
        }
        if (mapping?.deleted || mapping?.deleting) throw new Error('Linear card has a deletion tombstone but the source card exists')
        const card = record.data
        const columnRecord = await get('column', card.column_id)
        const boardRecord = columnRecord ? await get('board', columnRecord.data.board_id) : null
        if (!columnRecord || !boardRecord) throw new Error('Linear card source board or column is unavailable')
        const column = columnRecord.data
        const board = boardRecord.data
        const config = configuration(board)
        if (!config) {
          // A board-only configuration scopes export. Moving an already exported card
          // outside that scope requires a team mapping, never an implicit remote deletion.
          if (mapping) throw new Error('Linear exported card moved to a board without a team mapping')
          synced.set(key, null)
          return null
        }
        const relations = [relation('board', board.id), relation('column', column.id), relation('card', card.parent_id), relation('user', card.author_id)]
        mapping = await reserve('card', id, mapping, relations, { boardId: board.id, columnId: column.id, parentSourceId: card.parent_id || null })
        const parentMapping = card.parent_id ? await syncCard(card.parent_id) : null
        const description = await descriptionFor(record, column, board, mapping, parentMapping)
        const stateId = await stateFor(config, column)
        // Unmatched custom columns retain an existing state. New issues use Linear's
        // team default, and the exact local column is always present in the description.
        const input = { title: safe(card.title), description }
        if (stateId) input.stateId = stateId
        if (card.position !== null && card.position !== undefined && Number.isFinite(Number(card.position))) input.sortOrder = Number(card.position)
        let remote = await remoteFor('card', mapping)
        if (!remote) {
          if (!['reserved', 'creating'].includes(mapping.phase)) throw new Error('Linear owned issue is missing, refusing to recreate it blindly')
          mapping = await create('card', id, mapping, { ...input, teamId: config.teamId, ...(card.created_at ? { createdAt: card.created_at } : {}) })
          remote = { id: mapping.id, archivedAt: null, team: { id: config.teamId } }
        } else {
          // An upstream deletion is distinct from an archive, and needs operator repair.
          if (remote.trashed) throw new Error('Linear owned issue was deleted upstream, refusing to restore it as an archive')
          if (remote.archivedAt && !card.archived_at) await client.mutate('issueUnarchive', mapping.id, undefined, context)
          if (remote.team?.id !== config.teamId) input.teamId = config.teamId
          const updated = await client.mutate('issueUpdate', mapping.id, input, context)
          mapping = { ...mapping, phase: 'created', identifier: updated.identifier, url: validUrl(updated.url) }
        }
        if (card.archived_at && !remote.archivedAt) await client.mutate('issueArchive', mapping.id, undefined, context)
        mapping = await save('card', id, { ...mapping, teamId: config.teamId, archived: Boolean(card.archived_at), lastEventId: event.event_id })
        synced.set(key, mapping)
        return mapping
      } finally {
        active.delete(key)
      }
    }

    const syncComment = async (type, id) => {
      const key = `${type}:${id}`
      if (synced.has(key)) return synced.get(key)
      const record = await get(type, id)
      let mapping = await context.mapping.get(type, id)
      if (!record) {
        const deleted = await remove(type, id, mapping)
        synced.set(key, deleted)
        return deleted
      }
      const row = record.data
      const rootRecord = type === 'reply' ? await get('comment', row.comment_id) : record
      if (!rootRecord) throw new Error('Linear reply source comment is unavailable')
      const cardId = rootRecord.data.card_id
      const issue = await syncCard(cardId)
      if (!issue) {
        if (mapping) throw new Error('Linear exported comment moved outside configured boards')
        synced.set(key, null)
        return null
      }
      if (issue.deleted) throw new Error('Linear comment references a deleted source card')
      const parent = type === 'reply' ? await syncComment('comment', row.comment_id) : null
      if (type === 'reply' && (!parent || parent.deleted)) throw new Error('Linear reply parent is unavailable')
      const parentId = parent?.id || null
      const relations = [relation('card', cardId), relation('comment', type === 'reply' ? row.comment_id : null), relation('user', row.author_id)]
      const placement = { cardId, commentId: type === 'reply' ? row.comment_id : null, issueId: issue.id, parentId }
      if (mapping && (mapping.issueId !== issue.id || mapping.parentId !== parentId || mapping.replacing)) {
        // Linear cannot move comments. Delete the old owned comment before reserving a
        // replacement, retaining every old UUID as a tombstone. Replies follow the new root.
        mapping = await save(type, id, { ...mapping, replacing: true })
        const old = await remove(type, id, mapping)
        mapping = await save(type, id, {
          ...placement,
          id: randomUUID(), owner: randomUUID(), phase: 'reserved', deleted: false,
          sourceId: id, sourceType: type, reservedEventId: event.event_id,
          history: [...(old.history || []), { id: old.id, owner: old.owner, deleted: true }]
        }, relations)
      } else {
        if (mapping?.deleted || mapping?.deleting) throw new Error('Linear comment has a deletion tombstone but the source comment exists')
        mapping = await reserve(type, id, mapping, relations, placement)
      }
      const body = `${safe(row.body)}\n\n---\nAuthor: ${await authorName(record)}\nCombine ${type}: ${label(id)}\n${reference(mapping)}`
      const remote = await remoteFor(type, mapping)
      if (remote) {
        if (remote.issue?.id !== issue.id || (remote.parent?.id || null) !== parentId) throw new Error('Linear comment placement changed upstream, refusing to adopt it')
        await client.mutate('commentUpdate', mapping.id, { body }, context)
        mapping = { ...mapping, phase: 'created' }
      } else {
        if (!['reserved', 'creating'].includes(mapping.phase)) throw new Error('Linear owned comment is missing, refusing to recreate it blindly')
        mapping = await create(type, id, mapping, { body, issueId: issue.id, ...(parentId ? { parentId } : {}), ...(row.created_at ? { createdAt: row.created_at } : {}) })
      }
      mapping = await save(type, id, { ...mapping, lastEventId: event.event_id })
      synced.set(key, mapping)
      return mapping
    }

    const queue = []
    const queued = new Set()
    const enqueue = (type, id) => {
      if (!id || !TYPES.has(type)) return
      const key = `${type}:${id}`
      if (queued.has(key)) return
      queued.add(key)
      queue.push({ type, id })
    }
    const enqueueRows = async (type, filter) => {
      for (const row of await list(type, filter)) enqueue(type, row.entity_id)
    }
    const enqueueLinks = (type, row) => {
      if (!row) return
      if (type === 'attachment') enqueue('card', row.card_id)
      if (type === 'epic_row') enqueue('card', row.epic_id)
    }

    // Keep a delivery receipt for local blocker changes without rewriting the issue or its replies.
    const blockerOnly = event.entity_type === 'comment' && event.operation === 'update' &&
      Array.isArray(event.changed_fields) && event.changed_fields.length > 0 &&
      event.changed_fields.every(field => BLOCKER_FIELDS.has(field))
    if (!blockerOnly) enqueue(event.entity_type, event.entity_id)
    enqueueLinks(event.entity_type, event.before)
    enqueueLinks(event.entity_type, event.after)
    for (const item of queue) {
      checkAbort()
      const { type, id } = item
      if (type === 'card') await syncCard(id)
      if (type === 'comment' || type === 'reply') await syncComment(type, id)
      // Historical edges cover cascades even after SQL rows and their contexts vanish.
      for (const dependent of await context.state.get(indexKey(type, id)) || []) enqueue(dependent.type, dependent.id)
      if (type === 'board') {
        await enqueueRows('column', { board_id: id })
        await enqueueRows('epic_row', { board_id: id })
      }
      if (type === 'column') await enqueueRows('card', { column_id: id })
      if (type === 'card') {
        await enqueueRows('card', { parent_id: id })
        await enqueueRows('comment', { card_id: id })
      }
      if (type === 'comment') await enqueueRows('reply', { comment_id: id })
      if (type === 'user') {
        for (const childType of ['card', 'comment', 'reply']) await enqueueRows(childType, { author_id: id })
      }
      if (type === 'epic_row' || type === 'attachment') enqueueLinks(type, (await get(type, id))?.data)
    }
    // Unknown entity types have no outbound representation. Receipt is still retained.
    await context.checkpoint({ mappings: [], state: [{ key: receiptKey, value: { ...receipt, completed: true } }] })
  }

  const handle = (event, context) => {
    const next = pending.then(() => processEvent(event, context))
    pending = next.catch(() => {})
    return next
  }

  return { id: 'linear', version: 1, enabled: !disabledReason, ...(disabledReason ? { disabledReason } : {}), handle }
}

module.exports = { createLinearPlugin }
