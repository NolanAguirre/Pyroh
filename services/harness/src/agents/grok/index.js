const { createAcpClient } = require('../acp/client')

const createGrokClient = ({ model, reasoningEffort, ...options } = {}) => createAcpClient({
  ...options,
  label: 'Grok',
  installHint: 'Install the Grok CLI or set HARNESS_GROK_BIN.',
  loginCommand: 'grok login',
  cachedAuthMethod: 'cached_token',
  args: ['agent', '--no-leader',
    ...(model ? ['--model', model] : []),
    ...(reasoningEffort ? ['--reasoning-effort', reasoningEffort] : []),
    'stdio'],
})

module.exports = { createGrokClient }
