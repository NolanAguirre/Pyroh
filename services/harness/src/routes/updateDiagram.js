const { createDiagramStore } = require('../store/diagramStore')

module.exports = (req, res) => {
  const diagram = createDiagramStore(req.params.id).update(req.params.diagramId, req.body)
  return res.json({ diagram })
}
