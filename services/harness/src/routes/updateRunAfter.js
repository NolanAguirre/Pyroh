const runAfter = require('../harness/runAfter')

const updateRunAfter = (req, res) => {
  try {
    const session = runAfter.edit(req.params.id, req.body || {})
    return res.json({ session })
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message || String(err) })
  }
}

module.exports = updateRunAfter
