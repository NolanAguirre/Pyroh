const { randomUUID } = require('crypto')
const { DatabaseSync } = require('node:sqlite')
const config = require('../../config')
const { prepareIdeas, textKey } = require('./historyMatch')

const PAGE_SIZE = 50
const REDISCOVERIES = 3

const withDatabase = action => {
  const db = new DatabaseSync(config.dbPath)
  try {
    db.exec('PRAGMA busy_timeout = 2000')
    db.exec('PRAGMA foreign_keys = ON')
    return action(db)
  } finally {
    db.close()
  }
}

// Each independent member can discover an idea once per logical cycle.
// The first discovery establishes the idea. Harness has no proposer id.
const rediscoveries = `(
  SELECT MAX(0, COUNT(*) - 1) FROM (
    SELECT DISTINCT d.cycle_key, d.proposer_id
    FROM main.council_decision AS d
    WHERE d.workspace_id = current.workspace_id AND d.idea_id = current.idea_id
      AND d.proposer_id IS NOT NULL AND (:cycle IS NULL OR d.cycle_key <> :cycle)
  )
)`

const knownIdeas = (db, workspaceId, proposals) => {
  const lookup = db.prepare(`
    SELECT idea_id FROM main.council_decision
    WHERE workspace_id = ? AND text_key = ?
    LIMIT 1
  `)
  const aliases = new Map()
  for (const proposal of proposals) {
    const key = textKey(proposal.text)
    const row = lookup.get(workspaceId, key)
    if (row) aliases.set(key, row.idea_id)
  }
  return aliases
}

const prepare = async (run, match) => {
  if (run.epicBlocker || !run.proposals?.length) return
  const fresh = run.proposals.filter(proposal => proposal.origin === 'member')
  if (!fresh.length) {
    run.proposals.length = 0
    return
  }
  const { history, aliases } = withDatabase(db => {
    const history = db.prepare(`
      SELECT idea_id AS id, proposal_text AS text, rationale,
        (outcome = 'defer' AND ${rediscoveries} >= :threshold) AS eligible
      FROM main.council_decision AS current
      WHERE workspace_id = :workspace AND is_current = 1 AND outcome <> 'deny'
      ORDER BY created_at DESC, idea_id
    `).all({ workspace: run.workspaceId, cycle: run.cycleKey, threshold: REDISCOVERIES })
    return { history, aliases: knownIdeas(db, run.workspaceId, fresh) }
  })
  // Never hold a database connection over a model turn.
  await prepareIdeas(fresh, run.prompt || '', match, history, aliases)
  run.proposals.splice(0, run.proposals.length, ...fresh)
}

// Prefer the selected wording when equivalent proposals had different outcomes.
// Keep every other resolution and its complete votes in the same transaction.
const priority = resolution => {
  if (resolution.included) return 3
  if (resolution.outcome === 'approve') return 2
  return resolution.outcome === 'defer' ? 1 : 0
}

const writeDecisions = (db, run, round) => {
  const recorded = db.prepare(`
    SELECT 1 FROM main.council_decision WHERE workspace_id = ? AND run_id = ? LIMIT 1
  `).get(run.workspaceId, run.id)
  if (recorded) return

  // Another council can finish while this one is reviewing the same new idea.
  const aliases = knownIdeas(db, run.workspaceId, run.proposals)
  const canonical = new Map()
  for (const proposal of run.proposals) {
    const existing = aliases.get(textKey(proposal.text))
    if (existing) canonical.set(proposal.ideaId, existing)
  }
  const resolutions = new Map(round.resolutions.map(item => [item.proposalId, item]))
  const decisions = []
  const latest = new Map()
  for (const proposal of run.proposals) {
    const resolution = resolutions.get(proposal.id)
    if (!resolution || !proposal.ideaId) continue
    const ideaId = canonical.get(proposal.ideaId) || proposal.ideaId
    const votes = round.votes.filter(vote => vote.proposalId === proposal.id)
    const decision = { proposal, resolution, ideaId, votes }
    decisions.push(decision)
    const previous = latest.get(ideaId)
    if (!previous || priority(resolution) > priority(previous.resolution)) latest.set(ideaId, decision)
  }

  const retire = db.prepare(`
    UPDATE main.council_decision SET is_current = 0
    WHERE workspace_id = ? AND idea_id = ? AND is_current = 1
  `)
  const insert = db.prepare(`
    INSERT INTO main.council_decision (
      id, outcome, workspace_id, idea_id, cycle_key, run_id, proposal_id, proposer_id,
      text_key, proposal_text, rationale, reason, votes, included, is_current, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const now = Date.now()
  for (const ideaId of latest.keys()) retire.run(run.workspaceId, ideaId)
  for (const decision of decisions) {
    const { proposal, resolution, ideaId, votes } = decision
    insert.run(
      randomUUID(), resolution.outcome, run.workspaceId, ideaId, run.cycleKey, run.id, proposal.id,
      proposal.origin === 'member' ? proposal.proposerId : null,
      textKey(proposal.text), proposal.text, proposal.rationale || '', resolution.reason || '',
      JSON.stringify(votes), Number(resolution.included === true), Number(latest.get(ideaId) === decision), now,
    )
  }
}

const record = run => {
  const round = run.rounds?.at(-1)
  if (run.epicBlocker || !run.proposals?.length || !round?.resolutions?.length) return
  withDatabase(db => {
    db.exec('BEGIN IMMEDIATE')
    try {
      writeDecisions(db, run, round)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  })
}

const list = (workspaceId, offset = 0) => {
  const start = Number(offset)
  if (!Number.isSafeInteger(start) || start < 0) {
    throw Object.assign(new Error('Invalid council history offset'), { status: 400 })
  }
  const rows = withDatabase(db => db.prepare(`
    SELECT idea_id AS id, proposal_text AS text, outcome AS status, rationale,
      (
        SELECT COUNT(DISTINCT d.cycle_key) FROM main.council_decision AS d
        WHERE d.workspace_id = current.workspace_id AND d.idea_id = current.idea_id
          AND d.outcome = 'defer'
      ) AS deferralCount,
      ${rediscoveries} AS rediscoveryCount, created_at AS updatedAt, reason, votes
    FROM main.council_decision AS current
    WHERE workspace_id = :workspace AND is_current = 1
    ORDER BY created_at DESC, idea_id
    LIMIT :limit OFFSET :offset
  `).all({ workspace: workspaceId, cycle: null, limit: PAGE_SIZE + 1, offset: start }))
  const items = rows.slice(0, PAGE_SIZE).map(row => ({
    ...row,
    votes: JSON.parse(row.votes).map(({ memberId, decision, reason }) => ({ memberId, decision, reason })),
  }))
  return { items, next: rows.length > PAGE_SIZE ? start + PAGE_SIZE : null }
}

module.exports = { prepare, record, list }
