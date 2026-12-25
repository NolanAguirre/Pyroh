import { homedir, networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'

const HOST = process.env.HOST || 'localhost'
const PORT = Number(process.env.PORT || 6014)
const DATABASE_URL = process.env.DATABASE_URL
const HARNESS_PUBLIC_URL = (process.env.HARNESS_PUBLIC_URL || '').trim().replace(/\/+$/, '') || 'http://localhost:6060'
const HARNESS_WRITE_DIR = process.env.HARNESS_WRITE_DIR || '~/.harness'
const CHATGPT_CALLBACK_PORT = Number(process.env.CHATGPT_CALLBACK_PORT || 6018)
const CHATGPT_STATE_DIR = process.env.CHATGPT_STATE_DIR || join(homedir(), '.local', 'state', 'harness', 'chatgpt')
const CHATGPT_FILES_DIR = process.env.CHATGPT_FILES_DIR || join(CHATGPT_STATE_DIR, 'files')
const CHATGPT_ALLOWED_ORIGINS = process.env.CHATGPT_ALLOWED_ORIGINS
const CHATGPT_COOKIE_SECURE = process.env.CHATGPT_COOKIE_SECURE === 'true'
const OPENROUTER_SERVICE_URL = (process.env.OPENROUTER_SERVICE_URL || '').trim().replace(/\/+$/, '') || 'http://localhost:6024'
const VENICE_SERVICE_URL = (process.env.VENICE_SERVICE_URL || '').trim().replace(/\/+$/, '') || 'http://localhost:6025'
const HEXAPI_SERVICE_URL = (process.env.HEXAPI_SERVICE_URL || '').trim().replace(/\/+$/, '') || 'http://localhost:6026'
const RELAYLLM_SERVICE_URL = (process.env.RELAYLLM_SERVICE_URL || '').trim().replace(/\/+$/, '') || 'http://localhost:6027'
const HARNESS_SPELLCHECK_URL = (process.env.HARNESS_SPELLCHECK_URL || '').trim().replace(/\/+$/, '') || null
const HARNESS_SPELLCHECK_TIMEOUT_MS = Number(process.env.HARNESS_SPELLCHECK_TIMEOUT_MS || 20000)

const expandHome = value => value === '~' ? homedir() : value.startsWith('~/') ? join(homedir(), value.slice(2)) : value

if (!Number.isSafeInteger(HARNESS_SPELLCHECK_TIMEOUT_MS) || HARNESS_SPELLCHECK_TIMEOUT_MS <= 0) throw new Error('HARNESS_SPELLCHECK_TIMEOUT_MS must be a positive integer')

const localHosts = new Set(['localhost', 'www.localhost', '127.0.0.1', '[::1]', 'app.home'])
for (const { address } of Object.values(networkInterfaces()).flat().filter(Boolean)) {
  if (!address.includes('%')) localHosts.add(address.includes(':') ? `[${address}]` : address)
}
const defaultOrigins = [
  'http://app.home',
  ...[...localHosts].flatMap(host => [6060, 6015].map(port => `http://${host}:${port}`)),
  ...['app.home', 'localhost', '127.0.0.1', '[::1]'].flatMap(host => [`https://${host}:6443`, `https://${host}`])
]
const allowedOrigins = CHATGPT_ALLOWED_ORIGINS ? CHATGPT_ALLOWED_ORIGINS.split(',') : defaultOrigins

export const config = {
  host: HOST,
  port: PORT,
  databaseUrl: DATABASE_URL,
  publicUrl: HARNESS_PUBLIC_URL,
  writeDir: resolve(process.cwd(), expandHome(HARNESS_WRITE_DIR)),
  callbackPort: CHATGPT_CALLBACK_PORT,
  redirectUri: `http://127.0.0.1:${CHATGPT_CALLBACK_PORT}/auth/callback`,
  stateDir: CHATGPT_STATE_DIR,
  filesDir: CHATGPT_FILES_DIR,
  allowedOrigins: new Set(allowedOrigins.map(value => new URL(value.trim()).origin)),
  cookieSecure: CHATGPT_COOKIE_SECURE,
  spellcheckUrl: HARNESS_SPELLCHECK_URL,
  spellcheckTimeoutMs: HARNESS_SPELLCHECK_TIMEOUT_MS,
  agentName: 'Harness Chat',
  resource: 'https://api.openai.com/v1',
  openrouterResource: `${OPENROUTER_SERVICE_URL}/v1`,
  veniceResource: `${VENICE_SERVICE_URL}/v1`,
  hexapiResource: `${HEXAPI_SERVICE_URL}/v1`,
  relayllmResource: `${RELAYLLM_SERVICE_URL}/v1`,
  issuer: 'https://auth.openai.com',
  tokenEndpoint: 'https://auth.openai.com/api/accounts/oauth/token',
  scopes: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
}
