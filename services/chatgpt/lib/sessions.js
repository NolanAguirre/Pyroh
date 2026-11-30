import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { failure } from './errors.js'

const COOKIE_NAME = 'harness_chatgpt_session'
const SESSION_SECONDS = 60 * 60 * 24 * 365

export const createSessions = (pool, config) => {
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
  const load = async (request, response, next) => {
    try {
      const value = (request.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1)
      let session
      if (value && /^[A-Za-z0-9_-]{43}$/.test(value)) {
        const hash = createHash('sha256').update(value).digest('hex')
        const result = await pool.query('SELECT id, active_account_id FROM chatgpt.local_sessions WHERE token_hash = $1 AND expires_at > NOW() AND NOT deleted', [hash])
        session = result.rows[0]
      }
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
  const account = async (sessionId, accountId) => {
    const result = await pool.query('SELECT a.* FROM chatgpt.accounts AS a JOIN chatgpt.local_sessions AS s ON s.id = a.session_id WHERE a.id = $1 AND a.session_id = $2 AND NOT a.deleted AND NOT s.deleted AND s.expires_at > NOW()', [accountId, sessionId])
    if (!result.rows[0]) throw failure(404, 'Saved account not found')
    return result.rows[0]
  }
  const selected = async request => {
    const result = await pool.query('SELECT active_account_id FROM chatgpt.local_sessions WHERE id = $1 AND NOT deleted AND expires_at > NOW()', [request.localSession.id])
    const id = result.rows[0]?.active_account_id
    if (!id) throw failure(401, 'Choose a saved account or sign in with ChatGPT')
    return account(request.localSession.id, id)
  }
  return { guard, load, account, selected }
}
