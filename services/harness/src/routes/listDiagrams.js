const { createDiagramStore } = require('../store/diagramStore')

module.exports = (req, res) => {
  const diagrams = createDiagramStore(req.params.id).list()
  return res.json({ diagrams })
}
