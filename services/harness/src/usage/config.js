const os = require('os')
const path = require('path')

const OPENAI_ADMIN_KEY = process.env.OPENAI_ADMIN_KEY
const OPENAI_ORG_ID = process.env.OPENAI_ORG_ID
const CURSOR_ADMIN_API_KEY = process.env.CURSOR_ADMIN_API_KEY
const ANTHROPIC_ADMIN_API_KEY = process.env.ANTHROPIC_ADMIN_API_KEY
const XAI_MANAGEMENT_API_KEY = process.env.XAI_MANAGEMENT_API_KEY
const XAI_TEAM_ID = process.env.XAI_TEAM_ID
const VOICE_USAGE_DIR = process.env.VOICE_USAGE_DIR

// Keep billing-only secrets in this server module, out of inherited agent/shell environments.
for (const name of ['OPENAI_ADMIN_KEY', 'CURSOR_ADMIN_API_KEY', 'ANTHROPIC_ADMIN_API_KEY', 'XAI_MANAGEMENT_API_KEY']) delete process.env[name]

const trim = value => (value || '').trim()
const voicePath = trim(VOICE_USAGE_DIR) || path.join(os.homedir(), '.harness', 'voice-usage')

module.exports = {
  openaiKey: trim(OPENAI_ADMIN_KEY),
  openaiOrg: trim(OPENAI_ORG_ID),
  cursorKey: trim(CURSOR_ADMIN_API_KEY),
  anthropicKey: trim(ANTHROPIC_ADMIN_API_KEY),
  xaiKey: trim(XAI_MANAGEMENT_API_KEY),
  xaiTeam: trim(XAI_TEAM_ID),
  voiceDir: path.resolve(voicePath.startsWith('~/') ? path.join(os.homedir(), voicePath.slice(2)) : voicePath),
}
