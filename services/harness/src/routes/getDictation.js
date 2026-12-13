const dictation = require('../harness/dictation')

const getDictation = (_req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(dictation.get())
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message })
  }
}

module.exports = getDictation
