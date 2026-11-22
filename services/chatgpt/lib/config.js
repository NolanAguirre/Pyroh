import { homedir } from 'node:os'
import { join } from 'node:path'

const HOST = process.env.HOST || 'localhost'
const PORT = Number(process.env.PORT || 6014)
const DATABASE_URL = process.env.DATABASE_URL
const CHATGPT_CALLBACK_PORT = Number(process.env.CHATGPT_CALLBACK_PORT || 6016)
const CHATGPT_STATE_DIR = process.env.CHATGPT_STATE_DIR || join(homedir(), '.local', 'state', 'harness', 'chatgpt')
const CHATGPT_ALLOWED_ORIGINS = process.env.CHATGPT_ALLOWED_ORIGINS || 'http://localhost:6060,http://127.0.0.1:6060,http://[::1]:6060,http://localhost:6015,http://127.0.0.1:6015,http://[::1]:6015'
const CHATGPT_COOKIE_SECURE = process.env.CHATGPT_COOKIE_SECURE === 'true'

export const config = {
  host: HOST,
  port: PORT,
  databaseUrl: DATABASE_URL,
  callbackPort: CHATGPT_CALLBACK_PORT,
  redirectUri: `http://127.0.0.1:${CHATGPT_CALLBACK_PORT}/auth/callback`,
  stateDir: CHATGPT_STATE_DIR,
  allowedOrigins: new Set(CHATGPT_ALLOWED_ORIGINS.split(',').map(value => new URL(value.trim()).origin)),
  cookieSecure: CHATGPT_COOKIE_SECURE,
  agentName: 'Harness ChatGPT',
  resource: 'https://api.openai.com/v1',
  issuer: 'https://auth.openai.com',
  tokenEndpoint: 'https://auth.openai.com/api/accounts/oauth/token',
  scopes: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
}
