const { createDiagramStore } = require('../store/diagramStore')

module.exports = (req, res) => {
  const diagram = createDiagramStore(req.params.id).get(req.params.diagramId)
  return res.json({ diagram })
}
