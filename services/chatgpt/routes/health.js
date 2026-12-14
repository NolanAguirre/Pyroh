const health = (pool) => {
  return async (request, response) => {
    response.set('Cache-Control', 'no-store')

    try {
      await pool.query('SELECT 1')
      response.json({ name: 'chat', service: 'ready', database: 'ready' })
    } catch {
      response.status(503).json({ name: 'chat', service: 'ready', database: 'unavailable' })
    }
  }
}

export default health
