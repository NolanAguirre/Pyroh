const { apiError } = require('../lib/errors')

const registerRetrieveResponse = (app, queue) => {
  app.get('/v1/responses/:id', async (req, res) => {
    if (Object.keys(req.query).length) throw apiError('Retrieval query parameters are not supported', Object.keys(req.query)[0], 'unsupported_parameter')
    const response = await queue.retrieve(req.params.id)
    if (!response) throw apiError('Response not found or retention expired', 'response_id', 'response_not_found', 404)
    res.json(response)
  })
}

module.exports = registerRetrieveResponse
