import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { createConversations } from './conversations.js'
import { createWorkspaces } from './workspaces.js'
import { decodeReference } from './references.js'
import { failure } from './errors.js'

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
      throw failure(500, 'Could not read the Chat database configuration')
    }
  }
  if (ENV_USER && !/^[A-Za-z0-9_-]+$/.test(ENV_USER)) throw failure(400, 'ENV_USER must be an env-dir profile name')
  const databaseUrl = (ENV_USER ? await read(ENV_USER) : null) ?? await read('default')
  if (!databaseUrl) throw failure(400, 'Set DATABASE_URL or configure services/chat/env-dir/<profile>/DATABASE_URL')
  return databaseUrl
}

// Local tools have database access without a browser session. Use the same
// visible-message projection as the account-scoped Chat reference route.
export const createLocalReferenceReader = async onError => {
  const pool = new pg.Pool({
    connectionString: await configuredDatabase(),
    max: 2,
    allowExitOnIdle: true,
    connectionTimeoutMillis: 5000,
    query_timeout: 10000,
    statement_timeout: 10000,
    options: '-c default_transaction_read_only=on'
  })
  pool.on('error', onError)
  const store = createConversations(pool, createWorkspaces(pool))
  const read = async (referenceId, { preview = false } = {}) => {
    const decoded = decodeReference(referenceId)
    if (!decoded) throw failure(400, 'A valid Chat reference is required')
    const result = await pool.query(`
      SELECT conversation.account_id
      FROM chatgpt.conversations AS conversation
      JOIN chatgpt.accounts AS account ON account.id = conversation.account_id AND NOT account.deleted
      ${decoded.kind === 'message' ? "JOIN chatgpt.messages AS message ON message.conversation_id = conversation.id AND NOT message.deleted AND message.role IN ('user', 'assistant')" : ''}
      WHERE (conversation.workspace_id IS NULL OR EXISTS (
        SELECT 1 FROM chatgpt.workspaces AS workspace WHERE workspace.id = conversation.workspace_id
          AND workspace.account_id = conversation.account_id AND NOT workspace.deleted
      )) AND ${decoded.kind === 'message' ? 'message.id' : 'conversation.id'} = $1 AND NOT conversation.deleted
    `, [decoded.id])
    if (!result.rows[0]) throw failure(404, 'Reference not found')
    if (preview) return { reference_id: referenceId }
    return store.lookupReference(result.rows[0].account_id, referenceId)
  }
  return { read, close: () => pool.end() }
}
