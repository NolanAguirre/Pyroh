import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { failure } from './errors.js'

const COOKIE_NAME = 'harness_chatgpt_session'
const SESSION_SECONDS = 60 * 60 * 24 * 365

export const createSessions = (pool, config) => {
  let accountUsable = async () => false
  const allowedHosts = new Set([...config.allowedOrigins].map(value => new URL(value).host))
  // Nginx may forward $host without the browser-facing port.
  for (const origin of config.allowedOrigins) allowedHosts.add(new URL(origin).hostname)
  allowedHosts.add(`localhost:${config.port}`)
  allowedHosts.add(`127.0.0.1:${config.port}`)
  const guard = (request, response, next) => {
    response.set('Cache-Control', 'no-store')
    response.set('X-Content-Type-Options', 'nosniff')
    const origin = request.get('origin')
    const host = request.get('host')
    if (!allowedHosts.has(host) || (origin && !config.allowedOrigins.has(origin)) || request.get('sec-fetch-site') === 'cross-site') {
      return next(failure(403, 'This browser origin is not allowed'))
    }
    // Upload PUTs carry raw file bytes and are authorized by their single-use token or pending attachment ticket.
    const upload = request.method === 'PUT' && (request.path.startsWith('/uploads/') || request.path.startsWith('/attachments/'))
    if (!['GET', 'HEAD'].includes(request.method) && (!origin || (!upload && !request.is('application/json')))) {
      return next(failure(403, 'Use a same-origin JSON request'))
    }
    next()
  }
  const loadSession = ({ requireSelection }) => async (request, response, next) => {
    try {
      const value = (request.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1)
      let session
      if (value && /^[A-Za-z0-9_-]{43}$/.test(value)) {
        const hash = createHash('sha256').update(value).digest('hex')
        const result = await pool.query('SELECT id, active_account_id FROM chatgpt.local_sessions WHERE token_hash = $1 AND expires_at > NOW() AND NOT deleted', [hash])
        session = result.rows[0]
      }
      if ((requireSelection || request.query.embedded !== undefined) && !session?.active_account_id) return next(failure(401, 'A session with a selected account is required'))
      if (!session) {
        const token = randomBytes(32).toString('base64url')
        const hash = createHash('sha256').update(token).digest('hex')
        const result = await pool.query("INSERT INTO chatgpt.local_sessions (id, token_hash, expires_at) VALUES ($1, $2, NOW() + INTERVAL '365 days') RETURNING id, active_account_id", [randomUUID(), hash])
        session = result.rows[0]
        response.append('Set-Cookie', `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_SECONDS}${config.cookieSecure ? '; Secure' : ''}`)
      }
      request.localSession = session
      next()
    } catch {
      next(failure(503, 'The chat database is unavailable or needs its Sqitch changes deployed'))
    }
  }
  const accessibleAccounts = `
    SELECT a.*, s.id AS access_session_id, s.active_account_id
    FROM chatgpt.accounts AS a
    JOIN chatgpt.local_sessions AS s ON s.id = $1
    WHERE NOT a.deleted AND NOT s.deleted AND s.expires_at > NOW()
  `
  const list = async sessionId => {
    const result = await pool.query(`${accessibleAccounts} ORDER BY a.created_at, a.id`, [sessionId])
    return result.rows
  }
  const account = async (sessionId, accountId, connection = pool) => {
    const result = await connection.query(`${accessibleAccounts} AND a.id = $2`, [sessionId, accountId])
    if (!result.rows[0]) throw failure(404, 'Saved account not found')
    return result.rows[0]
  }
  const current = async session => {
    if (session.pinnedAccountId) {
      const pinned = await account(session.id, session.pinnedAccountId)
      if (pinned.active_account_id !== pinned.id) throw failure(409, 'The selected account changed', 'account_changed')
      return pinned
    }
    const available = await list(session.id)
    let selected = available.find(account => account.id === account.active_account_id)
    if (!selected) {
      for (const account of available) {
        if (await accountUsable(account)) {
          selected = account
          break
        }
      }
      selected ||= available[0] || null
    }
    if (selected && selected.active_account_id !== selected.id) {
      // Preserve a selection made by another request while choosing the default.
      const updated = await pool.query('UPDATE chatgpt.local_sessions SET active_account_id = $2, updated_at = NOW() WHERE id = $1 AND active_account_id IS NOT DISTINCT FROM $3::UUID AND NOT deleted AND expires_at > NOW() RETURNING id', [session.id, selected.id, selected.active_account_id])
      if (!updated.rowCount) return current(session)
    }
    return selected
  }
  const selected = async request => {
    const account = await current(request.localSession)
    if (!account) throw failure(401, 'Choose a saved account or sign in with ChatGPT')
    return account
  }
  const load = loadSession({ requireSelection: false })
  const requireSelection = loadSession({ requireSelection: true })
  return { guard, load, requireSelection, account, selected, current, list, setAccountUsable: check => { accountUsable = check } }
}
