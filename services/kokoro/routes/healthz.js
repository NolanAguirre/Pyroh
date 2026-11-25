const createHealthz = engine => {
  const healthz = (req, res) => {
    res.set('Cache-Control', 'no-store')
    engine.start()
    const status = engine.status()
    return res.status(status.ready ? 200 : 503).json(status)
  }
  return healthz
}

module.exports = createHealthz
