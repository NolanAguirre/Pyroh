import api from '../api'
import { at, tagId } from './serviceRoutes'

const PAGE_SIZE = 48
const BRIEF_INTERVAL = 20000
const busy = status => ['running', 'awaiting_input', 'subagent', 'queued', 'preparing'].includes(status)
const topLevel = row => !row.archived && !row.internalRole && !row.sidebarSummarizerOf
  && (!row.parentSessionId || row.childKind === 'fork')
  && !row.sidebarPath?.some(entry => entry.kind === 'session')

const spoken = (value, limit = 240) => {
  const text = String(value || '').replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*#`]/g, '').replace(/\s+/g, ' ').trim()
  if (text.length <= limit) return text
  return text.slice(0, limit).replace(/\s+\S*$/, '') + '…'
}

const context = session => [session.workspaceName, session.name].map(name => spoken(name, 60)).join(', ')
const pendingQuestion = questions => {
  const q = questions.find(item => !item.inherited && item.status === 'pending')
  if (!q) return null
  return {
    id: q.id, text: q.question, options: q.options || [], optionDescriptions: q.optionDescriptions || [],
    allowMultiple: Boolean(q.allowMultiple), allowFreeText: q.allowFreeText !== false,
    secret: Boolean(q.secret), kind: q.kind || 'question', details: q.details ?? null, runId: q.runId ?? null,
  }
}

const questionSpeech = question => {
  if (question.secret) return 'Private input requested. Please answer in the session.'
  if (question.kind !== 'question') return 'Please review the request in the session.'
  const choices = question.options.map((label, index) => `${index + 1}. ${label}`).join('. ')
  return spoken(`${question.text} ${choices}`)
}

const runSpeech = run => {
  if (run.status === 'completed') return spoken(run.result) || 'Run finished.'
  if (run.status === 'cancelled') return 'Run cancelled.'
  return `Run failed. ${spoken(run.error?.message || run.error)}`.trim()
}

// The list endpoint has no cursor. Keep the initial index and widen the recent
// window only if a burst of updates would put the previous snapshot out of reach.
const sessionChanges = async (get, latest) => {
  const path = '/api/sessions?orderBy=updatedAt&order=desc'
  if (latest != null) {
    const page = await get(`${path}&includeArchived=true&limit=${PAGE_SIZE}`)
    if (!page || page.sessions.length < PAGE_SIZE || page.sessions.at(-1).updatedAt <= latest) return page
    const full = await get(path)
    return full && { ...full, full: true, latest: page.sessions[0].updatedAt }
  }
  return get(path)
}

export const createConversationFeed = () => {
  const controller = new AbortController()
  const machines = new Map()
  const emitted = new Set()
  const watched = new Map()
  const outcomes = new Map()
  const summaries = new Map()
  const startedAt = Date.now()

  const watch = (sessionId, runId) => {
    if (controller.signal.aborted || !sessionId || !runId || emitted.has(`run:${sessionId}:${runId}`)) return
    if (!watched.has(sessionId)) watched.set(sessionId, new Set())
    watched.get(sessionId).add(runId)
    for (const state of machines.values()) {
      const row = state.rows.get(sessionId)
      if (row) row.since ??= row.updatedAt
    }
  }

  const readMachine = async machine => {
    const state = machines.get(machine) || { rows: new Map(), nextBrief: 0, names: new Map() }
    machines.set(machine, state)
    const events = []
    let failed = false

    // The aggregate UI methods silently omit failed remotes. Read the same
    // routes separately so a partial response never erases a machine's baseline.
    const get = async path => {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
        const response = await fetch(at(machine, path), { cache: 'no-store', signal })
        if (!response.ok) throw new Error(response.statusText)
        return await response.json()
      } catch {
        failed = true
        return null
      }
    }
    const emit = (id, sessionId, kind, text) => {
      if (emitted.has(id)) return
      emitted.add(id)
      events.push({ id, sessionId, kind, text })
    }

    const [index, directory, briefing] = await Promise.all([
      sessionChanges(get, state.latest),
      get('/api/workspaces'),
      Date.now() >= state.nextBrief ? get('/api/briefing') : null,
    ])
    if (directory) state.names = new Map(directory.workspaces.map(item => [item.id, item.name]))

    if (index) {
      if (index.full) {
        const current = new Set(index.sessions.map(row => tagId(row.id, machine)))
        for (const id of state.rows.keys()) {
          if (!current.has(id)) state.rows.delete(id)
        }
      }
      for (const row of index.sessions) {
        const id = tagId(row.id, machine)
        if (!topLevel(row)) {
          state.rows.delete(id)
          watched.delete(id)
          continue
        }
        const previous = state.rows.get(id)
        const updatedAt = row.updatedAt || row.createdAt
        const changed = previous?.updatedAt !== updatedAt || previous?.status !== row.status
          || previous?.completion !== row.pushCompletionRunId
        const inspect = state.latest != null && changed && (!busy(row.status) || busy(previous?.status))
        state.rows.set(id, {
          id, rawId: row.id, workspaceId: row.workspaceId, name: row.name || 'Untitled session',
          status: row.status, updatedAt, completion: row.pushCompletionRunId,
          pending: previous?.pending,
          since: previous?.since ?? (inspect ? Math.max(previous?.updatedAt || 0, startedAt) : null),
        })
      }
      state.latest = index.latest ?? index.sessions[0]?.updatedAt ?? state.latest ?? startedAt
    }

    const sessions = []
    const inspectSession = async (row, session) => {
      const { id, rawId } = row
      const detail = await get(`/api/sessions/${encodeURIComponent(rawId)}`)
      if (!detail) return
      if (detail.session.archived) {
        state.rows.delete(id)
        watched.delete(id)
        return
      }
      session.busy = busy(detail.session.status)
      session.question = session.busy ? pendingQuestion(detail.questions) : null
      const question = session.question
      row.pending = Boolean(question)
      if (question) emit(`question:${id}:${question.id}`, id, 'question', `${context(session)} asks. ${questionSpeech(question)}`)

      const targets = watched.get(id)
      for (const run of detail.runs) {
        if (run.inherited || !run.endedAt || run.localCommand) continue
        if (!targets?.has(run.id) && (row.since == null || run.endedAt <= row.since)) continue
        targets?.delete(run.id)
        const eventId = `run:${id}:${run.id}`
        if (emitted.has(eventId)) continue
        const text = runSpeech(run)
        const summary = summaries.get(id)
        if (summary?.at >= run.endedAt && (summary.completion || summary.text === text)) {
          emitted.add(eventId)
          summaries.delete(id)
          continue
        }
        outcomes.set(id, { at: run.endedAt, text })
        emit(eventId, id, run.status === 'completed' ? 'completion' : 'failure', `${context(session)}. ${text}`)
      }
      if (!targets?.size) watched.delete(id)
      row.since = null
    }
    const details = []
    if (index) for (const row of state.rows.values()) {
      const { id, workspaceId, name, status } = row
      const session = {
        id, workspaceId: tagId(workspaceId, machine), workspaceName: state.names.get(workspaceId) || workspaceId || 'Workspace',
        name, machine, busy: busy(status), question: null,
      }
      sessions.push(session)
      if (row.since != null || row.pending || status === 'awaiting_input' || (watched.has(id) && !session.busy)) {
        details.push(inspectSession(row, session))
      }
    }
    await Promise.all(details)

    if (briefing) {
      state.nextBrief = Date.now() + BRIEF_INTERVAL
      for (const topic of briefing.topics || []) {
        for (const brief of topic.briefs) {
          const id = `brief:${tagId(brief.id, machine)}`
          if (brief.seenAt != null || brief.listenedAt != null || emitted.has(id)) continue
          const sessionId = tagId(brief.sessionId, machine) || null
          const text = spoken(brief.brief)
          if (!text) continue
          // Briefing omits the source run ID. Completion notifications are
          // published after the run ends and may arrive several reads later.
          const completion = topic.name === 'Task completions' || Boolean(brief.deliveryStatus)
          const outcome = outcomes.get(sessionId)
          if (outcome && brief.createdAt >= outcome.at && (completion || outcome.text === text)) {
            emitted.add(id)
            outcomes.delete(sessionId)
            continue
          }
          if (sessionId) summaries.set(sessionId, { at: brief.createdAt, text, completion })
          const source = { workspaceName: brief.workspaceName || topic.workspaceName || 'Workspace', name: brief.title || topic.name }
          emit(id, sessionId, 'brief', `${context(source)}. ${text}`)
        }
      }
    }
    return { sessions: sessions.filter(session => state.rows.has(session.id)), events, failed }
  }

  const read = async () => {
    const empty = { sessions: [], events: [], unavailable: [] }
    if (controller.signal.aborted) return empty
    const { self, machines: configured } = await api.loadMachines()
    if (controller.signal.aborted) return empty
    const targets = self && configured.includes(self) ? configured : [null, ...configured]
    const results = await Promise.all(targets.map(readMachine))
    if (controller.signal.aborted) return empty
    return {
      sessions: results.flatMap(result => result.sessions),
      events: results.flatMap(result => result.events),
      unavailable: targets.flatMap((machine, index) => results[index].failed ? [machine || self || 'local'] : []),
    }
  }

  const stop = () => controller.abort()
  return { read, watch, stop }
}
