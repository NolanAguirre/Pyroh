const { createDiagramStore } = require('../store/diagramStore')

module.exports = (req, res) => {
  const { revision } = req.query
  if (typeof revision !== 'string' || !/^[1-9]\d*$/.test(revision)) {
    return res.status(400).json({ error: 'revision must be a positive integer' })
  }
  createDiagramStore(req.params.id).remove(req.params.diagramId, Number(revision))
  return res.status(204).end()
}
