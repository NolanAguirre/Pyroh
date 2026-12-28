const registerHealth = (app) => {
  app.all('/health', (_req, res) => {
    res.json({ ok: true })
  })
}

module.exports = registerHealth
