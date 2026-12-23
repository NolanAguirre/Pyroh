import express from 'express'
import { config } from './lib/config.js'
import { pool } from './lib/database.js'
import { createCredentials } from './lib/credentials.js'
import { createSessions } from './lib/sessions.js'
import { embeddedScope, embeddedConversation } from './lib/embedded.js'
import { createOAuth } from './lib/oauth.js'
import { createPairing } from './lib/pairing.js'
import { createProvider } from './lib/provider.js'
import { createClaude } from './lib/claude.js'
import { createConnections } from './lib/connections.js'
import { createModelCatalog } from './lib/modelCatalog.js'
import { createConversations } from './lib/conversations.js'
import { createSettings } from './lib/settings.js'
import settings from './routes/settings.js'
import settingsUpdate from './routes/settingsUpdate.js'
import workspaceSettingsUpdate from './routes/workspaceSettingsUpdate.js'
import { createWorkspaces } from './lib/workspaces.js'
import { createStories } from './lib/stories.js'
import storyRead from './routes/storyRead.js'
import storySave from './routes/storySave.js'
import storyContinue from './routes/storyContinue.js'
import storyCancel from './routes/storyCancel.js'
import { createTurns } from './lib/turns.js'
import { createUsage } from './lib/usage.js'
import { createFiles } from './lib/files.js'
import { createUploads } from './lib/uploads.js'
import { createAttachments } from './lib/attachments.js'
import attachmentCreate from './routes/attachmentCreate.js'
import attachmentUpload from './routes/attachmentUpload.js'
import attachmentRead from './routes/attachmentRead.js'
import { failure, logUnexpectedError, publicError } from './lib/errors.js'
import health from './routes/health.js'
import auth from './routes/auth.js'
import authClaude from './routes/authClaude.js'
import authClaudeDisconnect from './routes/authClaudeDisconnect.js'
import authStart from './routes/authStart.js'
import authSelect from './routes/authSelect.js'
import authLogout from './routes/authLogout.js'
import authRemove from './routes/authRemove.js'
import authPairingCreate from './routes/authPairingCreate.js'
import authPairingRedeem from './routes/authPairingRedeem.js'
import authDisconnect from './routes/authDisconnect.js'
import authCallback from './routes/authCallback.js'
import models from './routes/models.js'
import conversations from './routes/conversations.js'
import conversationCreate from './routes/conversationCreate.js'
import conversation from './routes/conversation.js'
import conversationExport from './routes/conversationExport.js'
import conversationArchive from './routes/conversationArchive.js'
import conversationPin from './routes/conversationPin.js'
import conversationRename from './routes/conversationRename.js'
import conversationMetrics from './routes/conversationMetrics.js'
import conversationFork from './routes/conversationFork.js'
import messageCreate from './routes/messageCreate.js'
import uploadCreate from './routes/uploadCreate.js'
import upload from './routes/upload.js'
import listFiles from './routes/files.js'
import fileRead from './routes/fileRead.js'
import fileSave from './routes/fileSave.js'
import workspaces from './routes/workspaces.js'
import workspaceCreate from './routes/workspaceCreate.js'
import workspaceMcpPut from './routes/workspaceMcpPut.js'
import workspaceMcpDelete from './routes/workspaceMcpDelete.js'
import mcp from './routes/mcp.js'
import reference from './routes/reference.js'

const credentials = createCredentials(config.stateDir)
const sessions = createSessions(pool, config)
const files = createFiles(config.filesDir)
const claude = createClaude({ config, files })
const connections = createConnections(claude)
const oauth = createOAuth(pool, credentials, sessions, config, connections)
const pairing = createPairing()
const provider = createModelCatalog(createProvider(oauth, config), claude, config)
const workspaceStore = createWorkspaces(pool)
const settingsStore = createSettings(pool, workspaceStore, provider)
const store = createConversations(pool, workspaceStore)
const usage = createUsage(pool, {
  getInheritance: async (accountId, conversations) => new Map(conversations.map(conversation => [conversation.id, {
    messageIds: conversation.provider_state?.inherited_message_ids || [],
    complete: !conversation.forked_from_id || Array.isArray(conversation.provider_state?.inherited_message_ids)
  }])),
  getModelMetadata: async (accountId, conversations) => new Map(conversations.map(conversation => [conversation.id, provider.modelMetadata(accountId, conversation.model)]))
})
const uploads = createUploads(files)
const attachments = createAttachments(config.writeDir)
const stories = createStories({ pool, sessions, store, provider, oauth, claude })
const turns = createTurns(pool, store, oauth, provider, files, sessions, config.stateDir, attachments, claude)
oauth.setOnLogout(accountId => claude.disconnect(accountId, () => turns.cancelAccount(accountId)))
const app = express()
const callbackApp = express()
let runtimeConnection
let ready = false
let stopping = false
let server
let callbackServer

app.disable('x-powered-by')
callbackApp.disable('x-powered-by')
app.get('/healthz', health(pool))
app.use(sessions.guard)
app.use(express.json({ limit: '3mb' }))
app.use((request, response, next) => {
  if (!ready) return next(failure(503, 'Chat setup is incomplete. Check the database, Sqitch deployment, and protected state directory, then restart the service.'))
  next()
})
app.route('/workspaces/:id/mcp/:provider')
  .put(sessions.requireSelection, workspaceMcpPut(oauth))
  .delete(sessions.requireSelection, workspaceMcpDelete(oauth))
  .all((request, response) => response.set('Allow', 'PUT, DELETE').status(405).end())
app.use(sessions.load)
app.use(embeddedScope(workspaceStore))
app.use('/conversations/:id', embeddedConversation(store))
app.all('/mcp', mcp(sessions, store))
app.get('/references/:referenceId', reference(sessions, store))
app.get('/auth', auth(oauth))
app.get('/auth/claude', authClaude(sessions, connections))
app.post('/auth/claude/disconnect', authClaudeDisconnect(sessions, claude, connections, turns, stories))
app.post('/auth/start', authStart(oauth))
app.post('/auth/select', authSelect(oauth))
app.post('/auth/logout', authLogout(oauth))
app.post('/auth/remove', authRemove(oauth))
app.post('/auth/pairing', authPairingCreate(pairing))
app.post('/auth/pairing/redeem', authPairingRedeem(pairing))
app.post('/auth/disconnect', authDisconnect(pairing))
app.get('/models', models(sessions, provider))
app.get('/settings', settings(sessions, settingsStore))
app.post('/settings', settingsUpdate(sessions, settingsStore))
app.post('/settings/workspace', workspaceSettingsUpdate(sessions, settingsStore))
app.get('/workspaces', workspaces(sessions, workspaceStore))
app.post('/workspaces', workspaceCreate(sessions, workspaceStore))
app.get('/conversations', conversations(sessions, store, usage))
app.post('/conversations', conversationCreate(sessions, store, provider))
app.get('/conversations/:id', conversation(sessions, store))
app.get('/conversations/:id/metrics', conversationMetrics(sessions, usage))
app.post('/conversations/:id/fork', conversationFork(sessions, store))
app.get('/conversations/:id/export', conversationExport(sessions, store))
app.post('/conversations/:id/archive', conversationArchive(sessions, store))
app.post('/conversations/:id/pin', conversationPin(sessions, store))
app.post('/conversations/:id/rename', conversationRename(sessions, store))
app.get('/conversations/:id/story', storyRead(sessions, stories))
app.post('/conversations/:id/story', storySave(sessions, stories))
app.post('/conversations/:id/story/continue', storyContinue(sessions, stories))
app.post('/conversations/:id/story/cancel', storyCancel(sessions, stories))
app.post('/conversations/:id/messages', messageCreate(sessions, turns))
app.post('/conversations/:id/attachments', attachmentCreate(sessions, store, attachments))
app.get('/conversations/:id/attachments/:attachmentId', attachmentRead(sessions, store, attachments))
app.put('/attachments/:id', attachmentUpload(sessions, store, attachments))
app.post('/uploads', uploadCreate(sessions, uploads, workspaceStore, store))
app.get('/files', listFiles(sessions, files, workspaceStore, store))
app.get('/files/read', fileRead(sessions, files, workspaceStore, store))
app.put('/files/save', fileSave(sessions, files, workspaceStore, store))
app.put('/uploads/*key', upload(sessions, uploads))
app.use((request, response) => response.status(404).json({ error: 'Route not found' }))
app.use((error, request, response, next) => {
  const malformed = error.type === 'entity.parse.failed'
  const tooLarge = error.type === 'entity.too.large'
  if (!malformed && !tooLarge) logUnexpectedError(error, { boundary: 'http', route: request.route?.path || '<middleware>', method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(request.method) ? request.method : '<other>' })
  if (response.headersSent) return next(error)
  if (request.path === '/mcp' && (malformed || tooLarge)) return response.status(malformed ? 400 : 413).json({
    jsonrpc: '2.0',
    id: null,
    error: { code: malformed ? -32700 : -32600, message: malformed ? 'Parse error: send valid JSON' : 'The request is too large' }
  })
  response.status(malformed ? 400 : tooLarge ? 413 : error.safe ? error.status : 500).json({
    error: malformed ? 'Send a valid JSON request' : tooLarge ? 'The request is too large' : publicError(error),
    ...(error.safe && error.code ? { code: error.code } : {}),
    ...(request.path === '/auth' ? { authenticated: false, account: null, accounts: [] } : {})
  })
})
callbackApp.get('/auth/callback', authCallback(oauth, config.callbackPort))
callbackApp.use((request, response) => response.status(404).type('text').send('Not found'))

const shutdown = async () => {
  if (stopping) return
  stopping = true
  ready = false
  oauth.stop()
  const timeout = setTimeout(() => process.exit(1), 20000)
  timeout.unref()
  const close = listener => new Promise(resolve => {
    if (!listener?.listening) return resolve()
    listener.close(() => resolve())
    listener.closeIdleConnections()
  })
  try {
    const closed = Promise.all([close(server), close(callbackServer)])
    await Promise.all([turns.stop(), stories.stop()])
    await closed
    runtimeConnection?.release()
    await pool.end()
  } catch {
    process.exitCode = 1
    console.error('Chat shutdown failed')
  } finally {
    clearTimeout(timeout)
  }
}

try {
  if (!config.databaseUrl) throw new Error('Missing database configuration')
  runtimeConnection = await pool.connect()
  const lock = await runtimeConnection.query("SELECT pg_try_advisory_lock(hashtextextended('chatgpt.runtime', 0)) AS acquired")
  if (!lock.rows[0].acquired) throw new Error('Another chat runtime is active')
  runtimeConnection.on('error', () => {
    console.error('Chat runtime database lock was lost')
    process.exitCode = 1
    shutdown()
  })
  await credentials.initialize()
  // The runtime lock prevents startup recovery or rotating refreshes racing another service process.
  await turns.initialize()
  await stories.initialize()
  ready = true
} catch {
  console.error('Chat setup incomplete: check database deployment, state directory, and single-instance startup')
  runtimeConnection?.release(true)
  runtimeConnection = null
}

if (ready) {
  turns.start()
  await new Promise(resolve => {
    callbackServer = callbackApp.listen(config.callbackPort, '127.0.0.1', () => {
      oauth.setCallbackAvailable(true)
      resolve()
    })
    callbackServer.on('error', () => {
      oauth.setCallbackAvailable(false)
      console.error('Chat OAuth callback listener unavailable')
      resolve()
    })
  })
}

server = app.listen(config.port, config.host, () => {
  console.log(`chat listening on ${config.host}:${config.port}`)
})
server.on('error', () => {
  console.error('Chat service could not listen')
  process.exitCode = 1
  shutdown()
})
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
