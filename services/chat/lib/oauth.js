import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { createSerial, failure, requireUuid } from './errors.js'

const TRANSACTION_MS = 10 * 60 * 1000
const TERMINAL_REFRESH_ERRORS = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused'])

export const createOAuth = (pool, credentials, sessions, config, connections) => {
  const jwks = createRemoteJWKSet(new URL('https://auth.openai.com/.well-known/jwks.json'))
  const accountSerial = createSerial()
  const sessionSerial = createSerial()
  const transactions = new Map()
  const pending = new Map()
  const problems = new Map()
  const running = new Map()
  const signingOut = new Set()
  let callbackAvailable = false
  let onLogout = async () => {}

  const invalidate = sessionId => {
    const state = pending.get(sessionId)
    if (state) transactions.delete(state)
    pending.delete(sessionId)
    problems.delete(sessionId)
  }
  const cleanup = setInterval(() => {
    for (const [state, transaction] of transactions) {
      if (transaction.expiresAt <= Date.now()) {
        transactions.delete(state)
        if (pending.get(transaction.sessionId) === state) {
          pending.delete(transaction.sessionId)
          problems.set(transaction.sessionId, 'Sign-in expired. Start again.')
        }
      }
    }
    if (problems.size > 1000) problems.delete(problems.keys().next().value)
  }, 30000)
  cleanup.unref()

  const verifyIdentity = async (token, clientId, nonce, subject) => {
    if (typeof token !== 'string') throw failure(401, 'OpenAI did not return an ID token')
    let payload
    try {
      const verified = await jwtVerify(token, jwks, {
        issuer: config.issuer,
        audience: clientId,
        requiredClaims: ['sub', 'exp', 'iat', ...(nonce ? ['nonce'] : [])],
        clockTolerance: 5,
        algorithms: ['RS256']
      })
      payload = verified.payload
    } catch {
      throw failure(401, 'The ChatGPT identity could not be verified. Start sign-in again.')
    }
    if (typeof payload.sub !== 'string' || !payload.sub || (nonce && payload.nonce !== nonce) || (subject && payload.sub !== subject)) {
      throw failure(401, 'The returned identity does not match this sign-in')
    }
    return payload
  }

  const exchange = async fields => {
    let response
    try {
      response = await fetch(config.tokenEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields),
        signal: AbortSignal.timeout(30000),
        redirect: 'error'
      })
    } catch {
      throw failure(502, 'OpenAI token service is unavailable. Try again later.')
    }
    let data
    try {
      data = await response.json()
    } catch {
      throw failure(502, 'OpenAI returned an invalid token response')
    }
    if (!response.ok) {
      const code = typeof data.error === 'string' ? data.error : data.error?.code
      throw failure(response.status === 400 || response.status === 401 ? 401 : 502,
        TERMINAL_REFRESH_ERRORS.has(code) ? 'The ChatGPT session expired. Sign in again.' : 'OpenAI could not authorize this session. Try signing in again.', code)
    }
    if (typeof data.access_token !== 'string' || !data.access_token || !Number.isFinite(Number(data.expires_in)) || Number(data.expires_in) <= 0 || String(data.token_type).toLowerCase() !== 'bearer') {
      throw failure(502, 'OpenAI returned incomplete credentials')
    }
    return data
  }

  const record = (data, account, previous = {}) => ({
    client_id: account.client_id,
    subject: account.subject,
    issuer: config.issuer,
    ext_agent_host_id: credentials.hostId(),
    access_token: data.access_token,
    refresh_token: data.refresh_token || previous.refresh_token,
    id_token: data.id_token || previous.id_token,
    token_type: 'Bearer',
    scopes: typeof data.scope === 'string' ? data.scope.split(/\s+/).filter(Boolean) : previous.scopes || [],
    expires_at: Date.now() + Number(data.expires_in) * 1000,
    saved_at: new Date().toISOString()
  })
  const savedTokens = async account => {
    const saved = await credentials.read(account.id)
    if (saved && (saved.client_id !== account.client_id || saved.subject !== account.subject || saved.ext_agent_host_id !== credentials.hostId())) {
      throw failure(401, 'The saved credentials do not match this account. Sign in again.')
    }
    return saved
  }
  const publicAccount = async account => {
    const saved = await savedTokens(account)
    return {
      id: account.id,
      email: account.email,
      label: account.label,
      linked: false,
      shared: true,
      plan_enabled: Boolean(saved?.scopes?.includes('chatgpt.tokens.use.direct') && account.plan_enabled)
    }
  }
  const status = async session => {
    const selected = await sessions.current(session)
    const available = session.pinnedAccountId ? [selected] : await sessions.list(session.id)
    const accounts = await Promise.all(available.map(publicAccount))
    const account = accounts.find(value => value.id === selected?.id) || null
    const saved = selected ? await savedTokens(selected) : null
    const connectionStatus = await connections.status(selected)
    const authenticated = Boolean(saved?.access_token && (saved.expires_at > Date.now() || saved.refresh_token) || connectionStatus.claude?.connected)
    const error = problems.get(session.id) || (!authenticated && !callbackAvailable ? 'OAuth callback listener is unavailable. Check CHATGPT_CALLBACK_PORT and restart the service.' : authenticated && !account?.plan_enabled ? 'Signed in, but permission to use your ChatGPT plan was not granted. Connect this account again to enable it.' : undefined)
    return { authenticated, account, accounts, connections: connectionStatus, pending: pending.has(session.id), ...(error && !connectionStatus.claude?.connected ? { error } : {}) }
  }

  const start = (session, accountId) => sessionSerial.run(session.id, async () => {
    if (!callbackAvailable) throw failure(503, 'OAuth callback listener is unavailable. Check CHATGPT_CALLBACK_PORT and restart the service.')
    const account = accountId ? await sessions.account(session.id, requireUuid(accountId)) : null
    if (account && signingOut.has(account.id)) throw failure(409, 'This account is signing out')
    const saved = account ? await savedTokens(account) : null
    invalidate(session.id)
    if (transactions.size >= 1000) throw failure(429, 'Too many pending sign-ins. Try again shortly.')
    const state = randomBytes(32).toString('base64url')
    const nonce = randomBytes(32).toString('base64url')
    const verifier = randomBytes(48).toString('base64url')
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: account?.client_id || 'dynamic_agent_client',
      redirect_uri: config.redirectUri,
      ext_agent_host_id: credentials.hostId(),
      scope: config.scopes,
      resource: config.resource,
      state,
      nonce,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url')
    })
    if (!account) params.set('agent_name_hint', config.agentName)
    if (saved?.id_token) params.set('id_token_hint', saved.id_token)
    if (account?.email) params.set('login_hint', account.email)
    if (account && !account.plan_enabled) params.set('prompt', 'consent')
    transactions.set(state, { sessionId: session.id, account, nonce, verifier, redirectUri: config.redirectUri, expiresAt: Date.now() + TRANSACTION_MS })
    pending.set(session.id, state)
    return { url: `https://auth.openai.com/api/accounts/authorize?${params}` }
  })

  const callback = async query => {
    const state = query.state
    if (typeof state !== 'string') throw failure(400, 'Invalid sign-in state')
    const transaction = transactions.get(state)
    if (!transaction || transaction.used) throw failure(400, 'This sign-in is invalid, expired, or already used')
    transaction.used = true
    return sessionSerial.run(transaction.sessionId, async () => {
      try {
        if (pending.get(transaction.sessionId) !== state || transaction.expiresAt <= Date.now()) throw failure(400, 'This sign-in expired or was replaced. Start again.')
        const session = await pool.query('SELECT id FROM chatgpt.local_sessions WHERE id = $1 AND NOT deleted AND expires_at > NOW()', [transaction.sessionId])
        if (!session.rows[0]) throw failure(401, 'The originating browser session expired')
        if (query.error) throw failure(401, query.error === 'access_denied' ? 'ChatGPT sign-in was cancelled or permission was declined' : 'ChatGPT could not complete sign-in')
        const clientId = query.client_id || transaction.account?.client_id
        if (typeof clientId !== 'string' || !clientId || clientId.length > 512 || clientId === 'dynamic_agent_client' || (transaction.account && clientId !== transaction.account.client_id)) {
          throw failure(401, 'The returned client registration does not match this sign-in')
        }
        if (typeof query.code !== 'string' || !query.code) throw failure(400, 'No authorization code was returned')
        const data = await exchange({ grant_type: 'authorization_code', client_id: clientId, code: query.code, code_verifier: transaction.verifier, redirect_uri: transaction.redirectUri, resource: config.resource })
        const identity = await verifyIdentity(data.id_token, clientId, transaction.nonce, transaction.account?.subject)
        const id = transaction.account?.id || randomUUID()
        const account = { id, client_id: clientId, subject: identity.sub }
        const tokens = record(data, account)
        const planEnabled = tokens.scopes.includes('chatgpt.tokens.use.direct')
        const email = typeof identity.email === 'string' ? identity.email : null
        const label = transaction.account?.label || `${email || 'ChatGPT account'} · ${id.slice(0, 8)}`
        await accountSerial.run(id, async () => {
          if (pending.get(transaction.sessionId) !== state || signingOut.has(id)) throw failure(409, 'This sign-in was cancelled. Start again.')
          const connection = await pool.connect()
          let wrote = false
          let previous
          try {
            await connection.query('BEGIN')
            if (transaction.account) {
              await connection.query('SELECT id FROM chatgpt.accounts WHERE id = $1 FOR UPDATE', [id])
              const current = await sessions.account(transaction.sessionId, id, connection)
              previous = await savedTokens(current)
              await connection.query('UPDATE chatgpt.accounts SET email = $2, plan_enabled = $3, updated_at = NOW() WHERE id = $1', [id, email, planEnabled])
            } else {
              await connection.query('INSERT INTO chatgpt.accounts (id, session_id, subject, client_id, email, label, plan_enabled) VALUES ($1, $2, $3, $4, $5, $6, $7)', [id, transaction.sessionId, identity.sub, clientId, email, label, planEnabled])
            }
            await credentials.write(id, tokens)
            wrote = true
            await connection.query('UPDATE chatgpt.local_sessions SET active_account_id = $2, updated_at = NOW() WHERE id = $1', [transaction.sessionId, id])
            await connection.query('COMMIT')
          } catch (error) {
            await connection.query('ROLLBACK').catch(() => {})
            if (wrote) {
              if (previous) await credentials.write(id, previous)
              else await credentials.remove(id)
            }
            throw error
          } finally {
            connection.release()
          }
        })
        problems.delete(transaction.sessionId)
      } catch (error) {
        problems.set(transaction.sessionId, error.safe ? error.message : 'Sign-in could not be saved. Try again.')
        throw error
      } finally {
        transactions.delete(state)
        if (pending.get(transaction.sessionId) === state) pending.delete(transaction.sessionId)
      }
    })
  }

  const select = (session, accountId) => sessionSerial.run(session.id, async () => {
    const account = await sessions.account(session.id, requireUuid(accountId))
    invalidate(session.id)
    await pool.query('UPDATE chatgpt.local_sessions SET active_account_id = $2, updated_at = NOW() WHERE id = $1', [session.id, account.id])
    return status(session)
  })

  const accessToken = account => accountSerial.run(account.id, async () => {
    if (signingOut.has(account.id)) throw failure(401, 'This account is signing out')
    let saved = await savedTokens(account)
    if (!saved) throw failure(401, 'Sign in with ChatGPT to continue')
    if (saved.expires_at <= Date.now() + 60000) {
      if (!saved.refresh_token) throw failure(401, 'The ChatGPT session expired. Sign in again.')
      try {
        const data = await exchange({ grant_type: 'refresh_token', client_id: account.client_id, refresh_token: saved.refresh_token, resource: config.resource })
        if (data.id_token) await verifyIdentity(data.id_token, account.client_id, null, account.subject)
        saved = record(data, account, saved)
        await credentials.write(account.id, saved)
        await pool.query('UPDATE chatgpt.accounts SET plan_enabled = $2, updated_at = NOW() WHERE id = $1', [account.id, saved.scopes.includes('chatgpt.tokens.use.direct')])
      } catch (error) {
        if (TERMINAL_REFRESH_ERRORS.has(error.code)) {
          await credentials.remove(account.id)
        }
        throw error
      }
    }
    if (!saved.scopes.includes('chatgpt.tokens.use.direct')) throw failure(403, 'Permission to use your ChatGPT plan was not granted. Connect this account again to enable it.')
    return saved.access_token
  })

  const revoke = async saved => {
    if (!saved?.refresh_token) return !saved?.access_token
    try {
      const discovery = await fetch('https://auth.openai.com/.well-known/openid-configuration', { signal: AbortSignal.timeout(10000), redirect: 'error' })
      if (!discovery.ok) return false
      const metadata = await discovery.json()
      const endpoint = new URL(metadata.revocation_endpoint)
      if (endpoint.origin !== config.issuer) return false
      for (const delay of [0, 300, 900]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay))
        try {
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: saved.refresh_token, token_type_hint: 'refresh_token', client_id: saved.client_id }),
            signal: AbortSignal.timeout(10000),
            redirect: 'error'
          })
          if (response.status === 200) return true
          if (response.status < 500) return false
        } catch {}
      }
    } catch {}
    return false
  }

  const disconnectAccount = (session, accountId, remove = false) => sessionSerial.run(session.id, async () => {
    invalidate(session.id)
    const account = accountId === undefined ? await sessions.current(session) : await sessions.account(session.id, requireUuid(accountId))
    if (!account) return { message: 'No saved account is selected.' }
    const id = account.id
    if (signingOut.has(id)) throw failure(409, 'This account is already signing out')
    signingOut.add(id)
    for (const transaction of transactions.values()) {
      if (transaction.account?.id === id) invalidate(transaction.sessionId)
    }
    for (const controller of running.get(id) || []) controller.abort()
    try {
      await onLogout(id)
      return await accountSerial.run(id, async () => {
        await sessions.account(session.id, id)
        const saved = await savedTokens(account)
        let confirmed = false
        try {
          confirmed = await revoke(saved)
        } finally {
          await credentials.remove(id)
          const connection = await pool.connect()
          try {
            await connection.query('BEGIN')
            await connection.query('SELECT id FROM chatgpt.accounts WHERE id = $1 FOR UPDATE', [id])
            await connection.query('UPDATE chatgpt.accounts SET plan_enabled = FALSE, deleted = $2, updated_at = NOW() WHERE id = $1', [id, remove])
            await connection.query('UPDATE chatgpt.account_grants SET deleted = TRUE, updated_at = NOW() WHERE account_id = $1 AND NOT deleted', [id])
            await connection.query('UPDATE chatgpt.pairing_codes SET deleted = TRUE, updated_at = NOW() WHERE account_id = $1 AND NOT deleted', [id])
            if (remove) await connection.query('UPDATE chatgpt.local_sessions SET active_account_id = NULL, updated_at = NOW() WHERE active_account_id = $1', [id])
            await connection.query('COMMIT')
          } catch (error) {
            await connection.query('ROLLBACK').catch(() => {})
            throw error
          } finally {
            connection.release()
          }
        }
        const message = remove ? 'Account removed from this server for all devices. Saved chats remain stored but are hidden.' : 'Signed out on all devices. The saved account and chats remain available for reconnecting.'
        return { account_id: id, message: confirmed ? message : `${message} Remote revocation was not confirmed. Disconnect this app in ChatGPT Settings.` }
      })
    } finally {
      signingOut.delete(id)
    }
  })
  const logout = (session, accountId) => disconnectAccount(session, accountId)
  const remove = (session, accountId) => disconnectAccount(session, requireUuid(accountId), true)
  const track = (accountId, controller) => {
    if (signingOut.has(accountId)) throw failure(401, 'This account is signing out')
    if (!running.has(accountId)) running.set(accountId, new Set())
    running.get(accountId).add(controller)
    return () => {
      const controllers = running.get(accountId)
      controllers?.delete(controller)
      if (!controllers?.size) running.delete(accountId)
    }
  }
  const stop = () => {
    clearInterval(cleanup)
    for (const controllers of running.values()) for (const controller of controllers) controller.abort()
  }
  const connected = async account => {
    if (signingOut.has(account.id)) return false
    const saved = await savedTokens(account)
    return Boolean(saved?.access_token && (saved.expires_at > Date.now() || saved.refresh_token))
  }
  const requireAuthenticated = async session => {
    const account = await sessions.account(session.id, session.active_account_id)
    if (account.active_account_id !== account.id || signingOut.has(account.id) ||
        !(await connected(account) || (await connections.status(account)).claude?.connected)) {
      throw failure(401, 'Sign in with the selected account')
    }
    return account
  }
  const changeDevice = (session, operation) => sessionSerial.run(session.id, async () => {
    invalidate(session.id)
    await operation()
    return status(session)
  })
  sessions.setAccountUsable(async account => {
    if (signingOut.has(account.id)) return false
    try {
      const saved = await savedTokens(account)
      if (account.plan_enabled && saved?.scopes?.includes('chatgpt.tokens.use.direct') && saved.access_token && (saved.expires_at > Date.now() || saved.refresh_token)) return true
    } catch {
      // Unreadable or mismatched credentials cannot supply a usable default.
    }
    const connectionStatus = await connections.status(account)
    return Boolean(connectionStatus.claude?.connected)
  })
  return { start, callback, status, select, logout, remove, connected, requireAuthenticated, changeDevice, accessToken, track, stop, setOnLogout: callback => { onLogout = callback }, setCallbackAvailable: value => { callbackAvailable = value } }
}
