const dictation = require('../harness/dictation')

const removeDictationNote = (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(dictation.removeNote(req.params.id))
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message })
  }
}

module.exports = removeDictationNote
