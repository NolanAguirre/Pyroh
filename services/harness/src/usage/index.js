const { getCodex } = require('./codex')
const { getClaude } = require('./claude')
const { getAntigravity } = require('./antigravity')
const { getOpenai } = require('./openai')
const { getAnthropic } = require('./anthropic')
const { getCursor } = require('./cursor')
const { getXai } = require('./xai')
const { getVoice } = require('./voice')
const { unavailable } = require('./common')

const safe = async (id, label, load) => {
  try { return await load() }
  catch { return { id, label, ...unavailable('unavailable', 'Usage could not be read. Try again later.'), lastAttemptAt: new Date().toISOString() } }
}

const getUsage = async (range, refresh) => {
  const [codex, claude, antigravity, openai, anthropic, cursor, xai, voice] = await Promise.all([
    safe('codex', 'Codex', () => getCodex(refresh)),
    safe('claude', 'Claude subscription', () => getClaude(refresh)),
    safe('antigravity', 'Antigravity subscription', () => getAntigravity(refresh)),
    getOpenai(range, refresh).catch(() => [{ id: 'openai', label: 'OpenAI API', ...unavailable('unavailable', 'OpenAI usage could not be read. Try again later.') }]),
    safe('anthropic', 'Claude API', () => getAnthropic(range, refresh)),
    safe('cursor', 'Cursor team spending', () => getCursor(range, refresh)),
    safe('xai', 'xAI API', () => getXai(range, refresh)),
    safe('voice-local', 'Local dictation activity', () => getVoice(range)),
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
    api: [...openai, anthropic, cursor, xai, voice],
  }
}

module.exports = { getUsage }
