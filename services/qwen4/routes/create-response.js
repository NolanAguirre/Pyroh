const { validateRequest } = require('../lib/request')

const registerCreateResponse = (app, queue) => {
  app.post('/v1/responses', async (req, res) => {
    res.status(200).json(await queue.enqueue(validateRequest(req.body)))
  })
}

module.exports = registerCreateResponse
