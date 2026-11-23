const OPENAI_API_KEY = process.env.OPENAI_API_KEY
const OPENAI_EMBEDDING_MODEL = process.env.OPENAI_EMBEDDING_MODEL
const MEMORY_EMBEDDING_TIMEOUT_MS = process.env.MEMORY_EMBEDDING_TIMEOUT_MS
const MEMORY_SEARCH_TIMEOUT_MS = process.env.MEMORY_SEARCH_TIMEOUT_MS
const MEMORY_SEARCH_BACKFILL_LIMIT = process.env.MEMORY_SEARCH_BACKFILL_LIMIT

const integerSetting = (value, fallback, maximum, name) => {
  const number = Number(value || fallback)
  if (!Number.isInteger(number) || number < 1 || number > maximum) {
    throw new Error(`${name} must be an integer from 1 to ${maximum}`)
  }
  return number
}

module.exports = {
  apiKey: (OPENAI_API_KEY || '').trim(),
  model: (OPENAI_EMBEDDING_MODEL || '').trim() || 'text-embedding-3-small',
  timeoutMs: integerSetting(MEMORY_EMBEDDING_TIMEOUT_MS, 15000, 60000, 'MEMORY_EMBEDDING_TIMEOUT_MS'),
  searchTimeoutMs: integerSetting(MEMORY_SEARCH_TIMEOUT_MS, 60000, 120000, 'MEMORY_SEARCH_TIMEOUT_MS'),
  backfillLimit: integerSetting(MEMORY_SEARCH_BACKFILL_LIMIT, 25, 100, 'MEMORY_SEARCH_BACKFILL_LIMIT'),
}
