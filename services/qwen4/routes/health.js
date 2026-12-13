const registerHealth = (app) => {
  app.get('/healthz', (req, res) => {
    res.json({ status: 'ok', service: 'qwen4', inference: 'external_queue_consumer' })
  })
}

module.exports = registerHealth
