import { createHash, randomBytes } from 'node:crypto'
import { failure, requireUuid } from './errors.js'

const hash = value => createHash('sha256').update(value).digest('hex')
const invalidCode = () => failure(400, 'This pairing code is invalid, expired, or already used. Create a new code on the connected device.')

export const createPairing = (pool, sessions, oauth) => {
  const limit = async (sessionId, address, action) => {
    // Use the socket peer, not caller-supplied forwarding headers. Proxied devices share this limit.
    for (const [key, maximum] of [[`session:${sessionId}`, 10], [`peer:${address}`, 60]]) {
      const result = await pool.query(`
        INSERT INTO chatgpt.pairing_limits AS l (key_hash, attempts)
        VALUES ($1, 1)
        ON CONFLICT (key_hash) DO UPDATE
        SET attempts = CASE WHEN l.window_started_at <= NOW() - INTERVAL '10 minutes' THEN 1 ELSE l.attempts + 1 END,
            window_started_at = CASE WHEN l.window_started_at <= NOW() - INTERVAL '10 minutes' THEN NOW() ELSE l.window_started_at END,
            updated_at = NOW()
        WHERE l.window_started_at <= NOW() - INTERVAL '10 minutes' OR l.attempts < $2
        RETURNING id
      `, [hash(`${action}:${key}`), maximum])
      if (!result.rowCount) throw failure(429, 'Too many pairing attempts. Wait 10 minutes and try again.')
    }
    await pool.query("DELETE FROM chatgpt.pairing_limits WHERE updated_at < NOW() - INTERVAL '1 day'")
  }

  const transaction = async operation => {
    const connection = await pool.connect()
    try {
      await connection.query('BEGIN')
      const result = await operation(connection)
      await connection.query('COMMIT')
      return result
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      connection.release()
    }
  }

  const create = async (session, accountId, address) => {
    await limit(session.id, address, 'create')
    const id = requireUuid(accountId)
    return transaction(async connection => {
      // All grant and code changes for an account lock its row first.
      await connection.query('SELECT id FROM chatgpt.accounts WHERE id = $1 FOR UPDATE', [id])
      const account = await sessions.account(session.id, id, connection)
      if (!await oauth.connected(account)) throw failure(409, 'Connect this account with ChatGPT before creating a pairing code.')
      await connection.query('UPDATE chatgpt.pairing_codes SET deleted = TRUE, updated_at = NOW() WHERE account_id = $1 AND session_id = $2 AND NOT deleted AND redeemed_at IS NULL', [id, session.id])
      const secret = randomBytes(16).toString('hex')
      const result = await connection.query(`
        INSERT INTO chatgpt.pairing_codes (account_id, session_id, secret_hash, expires_at)
        VALUES ($1, $2, $3, NOW() + INTERVAL '10 minutes')
        RETURNING expires_at
      `, [id, session.id, hash(secret)])
      return { code: secret.toUpperCase().match(/.{4}/g).join('-'), expires_at: result.rows[0].expires_at }
    })
  }

  const redeem = async (session, code, address) => {
    await limit(session.id, address, 'redeem')
    if (typeof code !== 'string' || code.length > 100) throw invalidCode()
    const secret = code.replace(/[\s-]/g, '').toLowerCase()
    if (!/^[0-9a-f]{32}$/.test(secret)) throw invalidCode()
    return transaction(async connection => {
      const found = await connection.query('SELECT account_id FROM chatgpt.pairing_codes WHERE secret_hash = $1', [hash(secret)])
      const id = found.rows[0]?.account_id
      if (!id) throw invalidCode()
      await connection.query('SELECT id FROM chatgpt.accounts WHERE id = $1 FOR UPDATE', [id])
      const result = await connection.query(`
        UPDATE chatgpt.pairing_codes
        SET redeemed_at = NOW(), redeemed_by_session_id = $2, updated_at = NOW()
        WHERE secret_hash = $1 AND NOT deleted AND redeemed_at IS NULL AND expires_at > CLOCK_TIMESTAMP()
        RETURNING account_id, session_id
      `, [hash(secret), session.id])
      const pairing = result.rows[0]
      if (!pairing) throw invalidCode()
      if (pairing.session_id === session.id) throw failure(409, 'Enter this code on the other device.')
      let account
      try {
        account = await sessions.account(pairing.session_id, id, connection)
      } catch (error) {
        if (error.status === 404) throw invalidCode()
        throw error
      }
      if (!await oauth.connected(account)) throw invalidCode()
      const target = await connection.query('SELECT id FROM chatgpt.local_sessions WHERE id = $1 AND NOT deleted AND expires_at > NOW() FOR UPDATE', [session.id])
      if (!target.rowCount) throw failure(401, 'This browser session expired. Reload and try again.')
      if (account.session_id !== session.id) {
        await connection.query(`
          INSERT INTO chatgpt.account_grants (account_id, session_id, granted_by_session_id)
          VALUES ($1, $2, $3)
          ON CONFLICT (session_id, account_id) DO UPDATE
          SET granted_by_session_id = EXCLUDED.granted_by_session_id, deleted = FALSE, updated_at = NOW()
        `, [id, session.id, pairing.session_id])
      }
      await connection.query('UPDATE chatgpt.local_sessions SET active_account_id = $2, updated_at = NOW() WHERE id = $1', [session.id, id])
      return { account_id: id }
    })
  }

  const disconnect = async (session, accountId) => {
    const id = requireUuid(accountId)
    return transaction(async connection => {
      await connection.query('SELECT id FROM chatgpt.accounts WHERE id = $1 FOR UPDATE', [id])
      const account = await sessions.account(session.id, id, connection)
      if (account.is_owner) throw failure(409, 'This browser owns the account. Use Sign out on all devices to disconnect ChatGPT.')
      await connection.query('UPDATE chatgpt.account_grants SET deleted = TRUE, updated_at = NOW() WHERE session_id = $1 AND account_id = $2 AND NOT deleted', [session.id, id])
      await connection.query('UPDATE chatgpt.pairing_codes SET deleted = TRUE, updated_at = NOW() WHERE session_id = $1 AND account_id = $2 AND NOT deleted', [session.id, id])
      await connection.query('UPDATE chatgpt.local_sessions SET active_account_id = NULL, updated_at = NOW() WHERE id = $1 AND active_account_id = $2', [session.id, id])
      return { account_id: id }
    })
  }

  return { create, redeem, disconnect }
}
