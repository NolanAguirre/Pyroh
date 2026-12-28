const os = require('os')
const path = require('path')

const trim = value => (value || '').trim()
const voicePath = trim(process.env.VOICE_USAGE_DIR) || path.join(os.homedir(), '.harness', 'voice-usage')

// Keep billing credentials out of inherited agent and shell environments.
const takeSecret = name => {
  const value = trim(process.env[name])
  delete process.env[name]
  return value
}

module.exports = {
  openaiKey: takeSecret('OPENAI_ADMIN_KEY'),
  openaiOrg: trim(process.env.OPENAI_ORG_ID),
  cursorKey: takeSecret('CURSOR_ADMIN_API_KEY'),
  anthropicKey: takeSecret('ANTHROPIC_ADMIN_API_KEY'),
  xaiKey: takeSecret('XAI_MANAGEMENT_API_KEY'),
  xaiTeam: trim(process.env.XAI_TEAM_ID),
  openRouterKey: takeSecret('OPENROUTER_API_KEY'),
  openRouterManagementKey: takeSecret('OPENROUTER_MANAGEMENT_KEY'),
  veniceKey: takeSecret('VENICE_API_KEY'),
  veniceAdminKey: takeSecret('VENICE_ADMIN_API_KEY'),
  hexKey: takeSecret('HEX_API_KEY'),
  falBillingKey: takeSecret('FAL_BILLING_KEY'),
  runPodKey: takeSecret('RUNPOD_API_KEY'),
  linearBillingKey: takeSecret('LINEAR_BILLING_API_KEY'),
  voiceDir: path.resolve(voicePath.startsWith('~/') ? path.join(os.homedir(), voicePath.slice(2)) : voicePath),
}
