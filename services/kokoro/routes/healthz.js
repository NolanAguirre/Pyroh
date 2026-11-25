const createHealthz = engine => {
  const healthz = async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const status = await engine.status()
    return res.status(status.ready ? 200 : 503).json(status)
  }
  return healthz
}

module.exports = createHealthz
