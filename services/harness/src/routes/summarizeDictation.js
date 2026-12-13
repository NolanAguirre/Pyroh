const dictation = require('../harness/dictation')

const summarizeDictation = async (_req, res) => {
  try {
    const state = await dictation.summarize()
    if (!res.destroyed) res.set('Cache-Control', 'no-store').json(state)
  } catch (error) {
    if (!res.destroyed) res.status(error.status || 500).json({ error: error.message })
  }
}

module.exports = summarizeDictation
