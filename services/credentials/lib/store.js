import { randomUUID } from 'node:crypto'
import { createCipher } from './cipher.js'

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
const identifier = value => typeof value === 'string' && /^[a-z][a-z0-9._:-]{0,127}$/.test(value)
const denied = Symbol()
const invalid = Symbol()
const unavailable = Symbol()

const transaction = async (pool, work) => {
  let client
  try {
    client = await pool.connect()
    await client.query('BEGIN')
    await client.query('SET LOCAL ROLE harness_credentials_store')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    if (client) {
      try {
        await client.query('ROLLBACK')
      } catch {
        client.release(true)
        client = null
      }
    }
    if (error === denied) throw new Error('access_denied')
    if (error === invalid) throw new Error('invalid_request')
    if (error === unavailable) throw new Error('credential_unavailable')
    throw new Error('storage_unavailable')
  } finally {
    client?.release()
  }
}

// The authentication layer supplies principal independently of the caller's requested binding.
const authorize = async (client, principal, binding, operation) => {
  const { providerId, accountId, purpose, credentialId, revision } = binding ?? {}
  if (!identifier(principal) || !uuid(providerId) || !uuid(accountId) || !identifier(purpose)) throw denied
  const grant = await client.query(`
    SELECT g.id, g.expires_at
    FROM credentials.grants AS g
    JOIN credentials.accounts AS a ON a.id = g.account_id AND a.provider_id = g.provider_id
    JOIN credentials.providers AS p ON p.id = g.provider_id
    WHERE g.principal = $1 AND g.provider_id = $2 AND g.account_id = $3
      AND g.purpose = $4 AND g.operation = $5
      AND g.revoked_at IS NULL AND NOT g.deleted AND NOT g.test
      AND (g.expires_at IS NULL OR g.expires_at > CLOCK_TIMESTAMP())
      AND a.enabled AND NOT a.deleted AND NOT a.test
      AND p.enabled AND NOT p.deleted AND NOT p.test
    FOR SHARE OF g, a, p
  `, [principal, providerId, accountId, purpose, operation])
  if (grant.rowCount !== 1) throw denied
  // Recheck against the database clock after waiting for any conflicting row locks.
  const requireCurrentGrant = async () => {
    if (!grant.rows[0].expires_at) return
    const current = await client.query(`
      SELECT id FROM credentials.grants WHERE id = $1 AND expires_at > CLOCK_TIMESTAMP()
    `, [grant.rows[0].id])
    if (!current.rowCount) throw denied
  }
  const scope = { providerId, accountId, purpose }
  if (operation === 'add') {
    if (credentialId !== undefined || revision !== undefined) throw invalid
    await requireCurrentGrant()
    return { ...scope, credentialId: randomUUID() }
  }
  if (!uuid(credentialId)) throw invalid
  const result = await client.query(`
    SELECT revision, revoked_at, updated_at FROM credentials.credentials
    WHERE id = $1 AND account_id = $2 AND purpose = $3 AND NOT deleted AND NOT test
    FOR UPDATE
  `, [credentialId, accountId, purpose])
  await requireCurrentGrant()
  const row = result.rows[0]
  if (!row || (operation !== 'metadata' && revision !== row.revision)) throw unavailable
  if (row.revoked_at && !['metadata', 'rewrap', 'remove'].includes(operation)) throw unavailable
  return { ...scope, credentialId, revision: row.revision, revokedAt: row.revoked_at, updatedAt: row.updated_at }
}

const metadata = scope => ({ ...scope, masked: '********' })

export const createStore = async pool => {
  const cipher = await transaction(pool, async client => {
    const { rows } = await client.query('SELECT DISTINCT key_id FROM credentials.credential_versions')
    return createCipher(rows.map(row => row.key_id))
  })

  const run = (operation, principal, binding, work) => transaction(pool, async client => {
    const scope = await authorize(client, principal, binding, operation)
    return work(client, scope)
  })

  const write = operation => (principal, binding, secret) => run(operation, principal, binding, async (client, scope) => {
    if (!Buffer.isBuffer(secret) || !secret.length || secret.length > 65536) throw invalid
    const result = operation === 'add'
      ? await client.query(`
          INSERT INTO credentials.credentials (id, account_id, purpose, revision)
          VALUES ($1, $2, $3, 1)
          ON CONFLICT DO NOTHING RETURNING revision, updated_at
        `, [scope.credentialId, scope.accountId, scope.purpose])
      : await client.query(`
          UPDATE credentials.credentials SET revision = revision + 1, updated_at = CLOCK_TIMESTAMP()
          WHERE id = $1 RETURNING revision, updated_at
        `, [scope.credentialId])
    if (result.rowCount !== 1) throw unavailable
    const { revision, updated_at: updatedAt } = result.rows[0]
    const version = { id: randomUUID(), revision, operation }
    const { keyId, nonce, ciphertext, tag } = cipher.seal(scope, version, secret)
    await client.query(`
      INSERT INTO credentials.credential_versions
        (id, credential_id, operation, revision, key_id, nonce, ciphertext, auth_tag)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    `, [version.id, scope.credentialId, operation, revision, keyId, nonce, ciphertext, tag])
    return metadata({ ...scope, revision, updatedAt, revokedAt: null })
  })

  const read = (principal, binding) => run('metadata', principal, binding, (_, scope) => metadata(scope))

  const revoke = (principal, binding) => run('revoke', principal, binding, async (client, scope) => {
    const { rows } = await client.query(`
      UPDATE credentials.credentials SET revoked_at = CLOCK_TIMESTAMP(), updated_at = CLOCK_TIMESTAMP()
      WHERE id = $1 RETURNING revoked_at, updated_at
    `, [scope.credentialId])
    return metadata({ ...scope, revokedAt: rows[0].revoked_at, updatedAt: rows[0].updated_at })
  })

  const remove = (principal, binding) => run('remove', principal, binding, async (client, scope) => {
    await client.query('DELETE FROM credentials.credential_versions WHERE credential_id = $1', [scope.credentialId])
    await client.query('DELETE FROM credentials.credentials WHERE id = $1', [scope.credentialId])
    return { credentialId: scope.credentialId, removed: true }
  })

  const rewrap = (principal, binding) => run('rewrap', principal, binding, async (client, scope) => {
    const { rows } = await client.query(`
      SELECT id, revision, operation, key_id, nonce, ciphertext, auth_tag FROM credentials.credential_versions
      WHERE credential_id = $1 FOR UPDATE
    `, [scope.credentialId])
    if (rows.length !== scope.revision) throw unavailable
    for (const version of rows) {
      const secret = cipher.open(scope, version)
      try {
        const { keyId, nonce, ciphertext, tag } = cipher.seal(scope, version, secret)
        await client.query(`
          UPDATE credentials.credential_versions
          SET key_id = $2, nonce = $3, ciphertext = $4, auth_tag = $5, updated_at = CLOCK_TIMESTAMP()
          WHERE id = $1
        `, [version.id, keyId, nonce, ciphertext, tag])
      } finally {
        secret.fill(0)
      }
    }
    return metadata(scope)
  })

  const withSecret = async (principal, binding, consume) => {
    const { scope, version } = await run('use', principal, binding, async (client, scope) => {
      const { rows } = await client.query(`
        SELECT id, revision, operation, key_id, nonce, ciphertext, auth_tag FROM credentials.credential_versions
        WHERE credential_id = $1 AND revision = $2 AND NOT deleted AND NOT test
      `, [scope.credentialId, scope.revision])
      if (!rows.length) throw unavailable
      return { scope, version: rows[0] }
    })
    let secret
    try {
      secret = cipher.open(scope, version)
      await consume(secret)
    } catch {
      throw new Error('credential_use_failed')
    } finally {
      secret?.fill(0)
    }
  }

  return {
    add: write('add'), replace: write('replace'), rotate: write('rotate'),
    read, revoke, remove, rewrap, withSecret, close: cipher.destroy
  }
}
