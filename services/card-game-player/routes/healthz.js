const healthz = database => {
  return async (request, response) => {
    response.set('Cache-Control', 'no-store')

    try {
      await database.ready()
      response.json({ service: 'card-game-player', status: 'ok', database: 'connected' })
    } catch {
      response.status(503).json({ service: 'card-game-player', status: 'unavailable', database: 'unavailable' })
    }
  }
}

export default healthz
