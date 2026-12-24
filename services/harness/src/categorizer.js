const config = require('./config')
const { getUiSettings } = require('./store/uiSettings')

const REQUEST_TIMEOUT_MS = 5000

const prepareChatName = (prompt) => {
  if (!config.categorizerUrl || typeof prompt !== 'string' || !prompt.trim()) return null
  try {
    if (!getUiSettings(config.writeDir).sessionNaming) return null
    const input = prompt.trim().slice(0, 2000).toWellFormed()
    const line = input.split(/[\r\n]/, 1)[0].replace(/\s+/gu, ' ').trim()
    const chars = Array.from(line)
    let name = chars.slice(0, 60).join('')
    if (chars.length > 60 && chars[60] !== ' ' && name.lastIndexOf(' ') > 30) {
      name = name.slice(0, name.lastIndexOf(' '))
    }
    return { input, name: name.trim() }
  } catch (err) {
    console.error(`categorizer: could not prepare chat name: ${err.message}`)
    return null
  }
}

// Fire-and-forget: naming is cosmetic, so failures are logged and never
// propagate into the run that triggered them.
const requestChatName = async (sessionId, input, key = sessionId) => {
  try {
    const body = {
      task: 'chat-name',
      key,
      input,
      callback: {
        url: `${config.publicUrl}/api/sessions/${encodeURIComponent(sessionId)}/auto-name`,
        method: 'POST',
      },
    }
    const response = await fetch(`${config.categorizerUrl}/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    await response.body?.cancel()
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
  } catch (err) {
    console.error(`categorizer: chat-name for ${sessionId} failed: ${err.cause?.code || err.message}`)
  }
}

module.exports = { prepareChatName, requestChatName }
