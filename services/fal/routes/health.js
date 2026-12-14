const createHealth = config => {
  return (request, response) => {
    response.set('Cache-Control', 'no-store')
    return response.status(config.apiKey ? 200 : 503).json({
      name: 'fal',
      service: 'ready',
      credentials: config.apiKey ? 'configured' : 'missing'
    })
  }
}

export default createHealth
