const express = require('express')
const db = require('../lib/db')
const metric = require('../lib/metrics/runUsage')
const { normalizeUsage } = require('../lib/source/usage')

const router = express.Router()
const valid = (value, pattern) => typeof value === 'string' && pattern.test(value)
const number = value => value == null ? null : Number(value)

// This endpoint reads only the requested facts. It never syncs, queues a
// computation or resolves an unknown session against another workspace.
router.post('/', async (req, res, next) => {
  const { workspaceId, pairs } = req.body || {}
  if (!valid(workspaceId, /^w_[A-Za-z0-9]{1,126}$/) || !Array.isArray(pairs) || pairs.length > 1000 ||
      !pairs.every(pair => valid(pair?.sessionId, /^s_[A-Za-z0-9_-]{1,126}$/) &&
        valid(pair.runId, /^r_[A-Za-z0-9_-]{1,126}$/) &&
        (pair.workspaceId === undefined || pair.workspaceId === workspaceId))) {
    return res.status(400).json({ error: 'Invalid workspace or turn batch' })
  }
  try {
    const { rows } = await db.query(
      `SELECT DISTINCT p.session_id, p.run_id, s.provider, r.duration_ms, r.input, r.output,
              r.cache_read, r.cache_write, r.reasoning, r.total,
              m.result -> 'runMetadata' -> p.run_id ->> 'status' AS status,
              CASE WHEN m.status IS NULL OR m.status != 'ok' THEN 'unavailable'
                   WHEN m.version != $5 OR m.source_fingerprint IS NULL
                     OR m.source_fingerprint IS DISTINCT FROM s.source_fingerprint THEN 'stale'
                   WHEN r.run_id IS NULL THEN 'missing'
                   ELSE 'current' END AS freshness
       FROM UNNEST($2::TEXT[], $3::TEXT[]) AS p(session_id, run_id)
       JOIN public.sessions AS s ON s.id = p.session_id AND s.workspace_id = $1
       LEFT JOIN public.metric_results AS m ON m.session_id = s.id AND m.metric = $4
       LEFT JOIN public.runs AS r ON r.session_id = s.id AND r.run_id = p.run_id`,
      [workspaceId, pairs.map(pair => pair.sessionId), pairs.map(pair => pair.runId), metric.name, metric.version],
    )
    const facts = rows.map(row => {
      const fact = { sessionId: row.session_id, runId: row.run_id, freshness: row.freshness }
      if (row.freshness !== 'current') return fact
      const usage = row.input == null ? null : normalizeUsage({
        input: number(row.input), output: number(row.output), cacheRead: number(row.cache_read),
        cacheWrite: number(row.cache_write), reasoning: number(row.reasoning), total: number(row.total),
      }, row.provider)
      const status = valid(row.status, /^[A-Za-z0-9_-]{1,64}$/) ? row.status : null
      return { ...fact, status, durationMs: number(row.duration_ms), usage }
    })
    res.set('Cache-Control', 'no-store').json({ workspaceId, facts })
  } catch (error) { next(error) }
})

module.exports = router
