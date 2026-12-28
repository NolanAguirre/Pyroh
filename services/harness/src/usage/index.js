const { getCodex } = require('./codex')
const { getClaude } = require('./claude')
const { getAntigravity } = require('./antigravity')
const { getOpenai } = require('./openai')
const { getAnthropic } = require('./anthropic')
const { getCursor } = require('./cursor')
const { getXai } = require('./xai')
const { getVoice } = require('./voice')
const { getOpenRouter } = require('./openrouter')
const { getVenice } = require('./venice')
const { getHex } = require('./hex')
const { getFal } = require('./fal')
const { getRunPod } = require('./runpod')
const { getLinear } = require('./linear')
const { serviceKey } = require('./serviceKey')
const { cached, digest } = require('./cache')
const billing = require('./config')
const { unavailable } = require('./common')

const safe = async (id, label, load) => {
  try { return await load() }
  catch { return { id, label, ...unavailable('unavailable', 'Usage could not be read. Try again later.'), lastAttemptAt: new Date().toISOString() } }
}

const getUsage = async (range, refresh) => {
  const account = (id, label, credentials, load, period = range) => safe(id, label, async () => {
    const keys = await credentials()
    const card = await cached({ id, scope: digest(keys), range: period, refresh, load: () => load(keys) })
    return { id, label, ...card }
  })

  const [codex, claude, antigravity, openai, anthropic, cursor, xai, voice, ...accounts] = await Promise.all([
    safe('codex', 'Codex', () => getCodex(refresh)),
    safe('claude', 'Claude subscription', () => getClaude(refresh)),
    safe('antigravity', 'Antigravity subscription', () => getAntigravity(refresh)),
    getOpenai(range, refresh).catch(() => [{ id: 'openai', label: 'OpenAI API', ...unavailable('unavailable', 'OpenAI usage could not be read. Try again later.') }]),
    safe('anthropic', 'Claude API', () => getAnthropic(range, refresh)),
    safe('cursor', 'Cursor team spending', () => getCursor(range, refresh)),
    safe('xai', 'xAI API', () => getXai(range, refresh)),
    safe('voice-local', 'Local dictation activity', () => getVoice(range)),
    account('openrouter', 'OpenRouter', async () => ({
      apiKey: billing.openRouterKey || await serviceKey('services/openrouter', 'OPENROUTER_API_KEY'),
      managementKey: billing.openRouterManagementKey,
    }), keys => getOpenRouter(range, keys)),
    account('venice', 'Venice', async () => ({
      apiKey: billing.veniceKey || await serviceKey('services/venice', 'VENICE_API_KEY'),
      adminKey: billing.veniceAdminKey,
    }), keys => getVenice(range, keys)),
    account('hex', 'HEX', () => billing.hexKey || serviceKey('services/hexapi', 'HEX_API_KEY'), getHex, null),
    account('fal', 'fal', () => billing.falBillingKey || serviceKey('services/fal', 'FAL_API_KEY', 'FAL_KEY'),
      key => getFal(range, key)),
    account('runpod', 'RunPod', () => billing.runPodKey, key => getRunPod(range, key)),
    ...(billing.linearBillingKey
      ? [account('linear-ai', 'Linear AI', () => billing.linearBillingKey, key => getLinear(range, key))]
      : []),
  ])
  return {
    generatedAt: new Date().toISOString(), range: { start: range.start, end: range.end },
    subscriptions: [
      { ...codex, history: (codex.history || []).filter(row => row.date >= range.start && row.date <= range.end) },
      { id: 'chatgpt', label: 'ChatGPT', source: { label: 'ChatGPT usage settings', url: 'https://chatgpt.com/#settings/Usage' },
        ...unavailable('unsupported', 'Separate ChatGPT product allowances are not exposed by the configured chat service. Codex-reported shared pools appear once in the Codex card and are not a second ChatGPT balance.') },
      { id: 'cursor-subscription', label: 'Cursor subscription', source: { label: 'Cursor SDK / account usage', url: 'https://cursor.com/dashboard' },
        ...unavailable('unsupported', 'The configured Cursor SDK does not expose personal subscription allowance remaining. Team on-demand spending is shown separately when admin access is configured.') },
      { id: 'grok-subscription', label: 'Grok subscription', source: { label: 'Grok account', url: 'https://grok.com' },
        ...unavailable('unsupported', 'Grok ACP context and token usage do not report subscription allowance. xAI API spending uses a separate billing account and management key.') },
      claude,
      antigravity,
    ],
    api: [
      ...openai, anthropic, cursor, xai, ...accounts,
      { id: 'relayllm', label: 'RelayLLM', source: { label: 'Open RelayLLM', url: 'https://relayllm.ai/' },
        ...unavailable('unsupported', 'RelayLLM reports credits and request charges in its console. It has no documented billing API.') },
      voice,
    ],
  }
}

module.exports = { getUsage }
