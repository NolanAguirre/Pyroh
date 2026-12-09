import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { createConversations } from './conversations.js'
import { createWorkspaces } from './workspaces.js'
import { decodeReference } from './references.js'
import { failure, publicError } from './errors.js'

const DATABASE_URL = process.env.DATABASE_URL
const ENV_USER = process.env.ENV_USER || process.env.USER

const configuredDatabase = async () => {
  if (DATABASE_URL) return DATABASE_URL
  const directory = new URL('../env-dir/', import.meta.url)
  const read = async name => {
    try {
      return (await readFile(new URL(`${name}/DATABASE_URL`, directory), 'utf8')).trim()
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw failure(500, 'Could not read the ChatGPT database configuration')
    }
  }
  if (ENV_USER && !/^[A-Za-z0-9_-]+$/.test(ENV_USER)) throw failure(400, 'ENV_USER must be an env-dir profile name')
  const databaseUrl = (ENV_USER ? await read(ENV_USER) : null) ?? await read('default')
  if (!databaseUrl) throw failure(400, 'Set DATABASE_URL or configure services/chatgpt/env-dir/<profile>/DATABASE_URL')
  return databaseUrl
}

const main = async () => {
  const references = process.argv.slice(2)
  if (!references.length || references.includes('--help')) {
    console.log('Usage: services/chatgpt/scripts/read-reference <chatgpt_c_...|chatgpt_m_...> [...]')
    console.log('Prints a JSON array of visible transcripts or individual messages with conversation context.')
    console.log('Uses DATABASE_URL, or env-dir/<ENV_USER or USER>/DATABASE_URL with env-dir/default as fallback.')
    console.log('Requires installed service dependencies and database SELECT access. No browser session is used.')
    console.log('Database access can read references across accounts. Deleted accounts, workspaces, chats, and messages are excluded.')
    if (!references.length) process.exitCode = 1
    return
  }
  const invalid = references.find(reference => !decodeReference(reference))
  if (invalid !== undefined) throw failure(400, 'Every argument must be a complete lowercase ChatGPT reference')
  const pool = new pg.Pool({
    connectionString: await configuredDatabase(),
    max: 1,
    connectionTimeoutMillis: 5000,
    query_timeout: 10000,
    statement_timeout: 10000,
    options: '-c default_transaction_read_only=on'
  })
  pool.on('error', () => {
    console.error('ChatGPT database connection unavailable')
    process.exitCode = 1
  })
  const store = createConversations(pool, createWorkspaces(pool))
  try {
    const results = []
    for (const referenceId of references) {
      try {
        const decoded = decodeReference(referenceId)
        const result = await pool.query(`
          SELECT conversation.account_id
          FROM chatgpt.conversations AS conversation
          JOIN chatgpt.accounts AS account ON account.id = conversation.account_id AND NOT account.deleted
          ${decoded.kind === 'message' ? "JOIN chatgpt.messages AS message ON message.conversation_id = conversation.id AND NOT message.deleted AND message.role IN ('user', 'assistant')" : ''}
          WHERE ${decoded.kind === 'message' ? 'message.id' : 'conversation.id'} = $1 AND NOT conversation.deleted
        `, [decoded.id])
        if (!result.rows[0]) throw failure(404, 'Reference not found')
        results.push({ ok: true, ...await store.lookupReference(result.rows[0].account_id, referenceId) })
      } catch (error) {
        results.push({ ok: false, reference_id: referenceId, error: publicError(error) })
        process.exitCode = 1
      }
    }
    console.log(JSON.stringify(results, null, 2))
  } finally {
    await pool.end()
  }
}

main().catch(error => {
  console.error(publicError(error))
  process.exitCode = 1
})
