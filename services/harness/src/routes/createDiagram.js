const { createDiagramStore } = require('../store/diagramStore')

module.exports = (req, res) => {
  const diagram = createDiagramStore(req.params.id).create(req.body)
  return res.status(201).json({ diagram })
}
