const config = require('./config')
const { BASE_IGNORE, createSpellcheck } = require('../../spellcheck/lib/client')
const workspaceStore = require('./store/workspaceStore')

const ignoreWords = async () => {
  const words = new Set(BASE_IGNORE)
  try {
    for (const workspace of await workspaceStore.listWorkspacesAsync(config.writeDir)) {
      const name = String(workspace.name || '').toLowerCase().trim()
      if (!name) continue
      words.add(name)
      for (const part of name.split(/[\s_-]+/)) if (part) words.add(part)
    }
  } catch (err) {
    console.error(`spellcheck: workspace names unavailable: ${err && err.message ? err.message : err}`)
  }
  return [...words]
}

let ignoreCache = null
let ignoreExpiresAt = 0
const cachedIgnoreWords = () => {
  if (!ignoreCache || Date.now() >= ignoreExpiresAt) {
    ignoreExpiresAt = Date.now() + 60000
    ignoreCache = ignoreWords()
  }
  return ignoreCache
}

const { correctText } = createSpellcheck({
  url: config.spellcheckUrl,
  timeoutMs: config.spellcheckTimeoutMs,
  ignoreWords: cachedIgnoreWords,
})

module.exports = { correctText }
