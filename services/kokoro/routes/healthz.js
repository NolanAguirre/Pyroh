const createHealthz = engine => {
  const healthz = async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const { ready, busy } = await engine.status()
    return res.status(ready ? 200 : 503).json({ ready, busy })
  }
  return healthz
}

module.exports = createHealthz
