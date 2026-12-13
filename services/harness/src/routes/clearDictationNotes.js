const dictation = require('../harness/dictation')

const clearDictationNotes = (_req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(dictation.clear())
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message })
  }
}

module.exports = clearDictationNotes
