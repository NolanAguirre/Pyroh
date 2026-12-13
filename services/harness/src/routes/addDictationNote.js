const dictation = require('../harness/dictation')

const addDictationNote = (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(dictation.addNote(req.body))
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message })
  }
}

module.exports = addDictationNote
