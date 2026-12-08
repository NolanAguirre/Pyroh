const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const SERIALIZATION = 'harness-visible-messages-json-v3'
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
  return value
}
const serialize = value => JSON.stringify(canonical(value))
const fingerprint = value => crypto.createHash('sha256').update(typeof value === 'string' ? value : serialize(value)).digest('hex')
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}

const promptKey = block => {
  if (block.kind !== 'prompt' || typeof block.content !== 'string') return null
  if (block.messageId) return serialize([block.sessionId, block.runId, 'message', block.messageId])
  if (!Number.isSafeInteger(block.sectionIndex) || block.sectionIndex < 0 || !block.sessionId || !block.runId) return null
  // Older replays have no messageId. A source event identifies a send even
  // without a capture ID. Never group sections by their text or label.
  const source = block.sources?.find(item => item.file && Number.isSafeInteger(item.line))
  const event = source ? [source.file, source.line] : Number.isFinite(block.order) ? ['order', block.order] : null
  if (!event && !block.captureId) return null
  return serialize([block.sessionId, block.runId, block.captureId ?? null, event])
}

const messages = blocks => {
  const entries = []
  const prompts = new Map()
  for (const block of blocks) {
    const key = promptKey(block)
    if (key !== null) {
      if (!prompts.has(key)) {
        const entry = { sections: [] }
        prompts.set(key, entry)
        entries.push(entry)
      }
      prompts.get(key).sections.push(block)
    } else entries.push({ block })
  }
  return entries.map(entry => {
    if (entry.sections) return { role: 'user', type: 'prompt', content: entry.sections
      .sort((a, b) => (a.sectionIndex ?? 0) - (b.sectionIndex ?? 0)).map(block => block.content).join('') }
    const block = entry.block
    return { role: block.kind === 'prompt' ? 'user' : block.role,
      type: block.kind, ...(block.name ? { name: block.name } : {}),
      ...(block.toolId ? { tool_call_id: block.toolId } : {}), content: block.content }
  })
}

const createReplayTokenizer = () => {
  const encoders = new Map()
  const cache = new Map()
  const identities = new Map()
  let library
  let version = null
  let unavailable = null
  try {
    library = require('js-tiktoken')
    let dir = path.dirname(require.resolve('js-tiktoken'))
    while (path.dirname(dir) !== dir) {
      const file = path.join(dir, 'package.json')
      if (fs.existsSync(file)) {
        const metadata = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (metadata.name === 'js-tiktoken') {
          version = metadata.version
          break
        }
      }
      dir = path.dirname(dir)
    }
  } catch (error) { unavailable = `CPU tokenizer unavailable: ${error.message}` }
  const identify = model => {
    const name = String(model || 'unknown').toLowerCase()
    const modern = /^(?:gpt-4o|gpt-4\.1|gpt-5|o[134](?:-|$))/.test(name)
    const legacy = /^(?:gpt-3\.5|gpt-4(?:-|$))/.test(name)
    const encoding = legacy ? 'cl100k_base' : 'o200k_base'
    const identity = { package: 'js-tiktoken', version, model, encoding,
      approximation: !modern && !legacy,
      reason: modern || legacy ? 'Model-family encoding, approximate provider message serialization.'
        : 'Proxy encoding: no supported public tokenizer mapping for this model.',
      serialization: SERIALIZATION, unavailable }
    identities.set(String(model), identity)
    return identity
  }
  const count = (text, model, serialization = SERIALIZATION) => {
    const identity = identify(model)
    const hash = fingerprint(text)
    const key = `${identity.version}:${identity.encoding}:${serialization}:${hash}`
    // Without a tokenizer, about four characters per token keeps estimates available.
    const rough = Math.ceil(text.length / 4)
    if (unavailable) return { tokens: rough, fingerprint: hash, identity }
    if (!cache.has(key)) {
      try {
        if (!encoders.has(identity.encoding)) encoders.set(identity.encoding, library.getEncoding(identity.encoding))
        // Transcript text can contain literal special-token spellings.
        cache.set(key, encoders.get(identity.encoding).encode(text, [], []).length)
      } catch (error) {
        unavailable = `Tokenization failed: ${error.message}`
        return { tokens: rough, fingerprint: hash, identity: { ...identity, unavailable } }
      }
    }
    return { tokens: cache.get(key), fingerprint: hash, identity }
  }
  const visible = block => block.kind !== 'boundary' && block.visibility !== 'provider-dependent' && block.kind !== 'thinking'
  const request = (blocks, model) => count(serialize(messages(blocks.filter(visible))), model)
  const output = (blocks, model) => count(blocks.filter(block => block.generated && visible(block)).map(block =>
    block.kind === 'tool_call' ? serialize({ name: block.name, arguments: block.content })
      : typeof block.content === 'string' ? block.content : serialize(block.content)).join('\n'), model, 'visible-generated-text-v2')
  return { request, output, identities: () => [...identities.values()], cacheSize: () => cache.size }
}

module.exports = { createReplayTokenizer, serialize, fingerprint, freeze }
