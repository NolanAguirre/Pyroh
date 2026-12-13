const config = require('../lib/config')
const { apiError } = require('../lib/errors')

const registerModels = (app) => {
  app.get('/v1/models', (req, res) => {
    if (Object.keys(req.query).length) throw apiError('Model list query parameters are not supported')
    res.json({ object: 'list', data: [{ id: config.model, object: 'model', created: 0, owned_by: 'Qwen' }] })
  })
}

module.exports = registerModels
