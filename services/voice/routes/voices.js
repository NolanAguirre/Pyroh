const config = require('../config')
const createKokoro = require('../providers/kokoro')

const createVoicesRoute = () => {
  const kokoro = createKokoro({ url: config.kokoroUrl, defaultVoice: config.kokoroVoice })
  const maxActiveRequests = 2
  let activeRequests = 0

  const unavailable = error => ({
    available: false,
    defaultVoice: config.kokoroVoice,
    voices: [],
    ...(error ? { error } : {}),
  })

  const voices = async (req, res) => {
    res.set('Cache-Control', 'no-store')
    if (!config.ttsAvailable) return res.json(unavailable())
    if (req.aborted || res.destroyed) return
    if (activeRequests >= maxActiveRequests) {
      res.set('Retry-After', '1')
      return res.status(503).json(unavailable('Local Kokoro voice requests are busy. Try again shortly'))
    }

    activeRequests += 1
    const controller = new AbortController()
    const abort = () => controller.abort()
    let timedOut = false
    req.once('aborted', abort)
    res.once('close', abort)
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
      if (!req.aborted && !res.destroyed) {
        res.status(504).json(unavailable('Local Kokoro voice request timed out'))
      }
    }, config.ttsTimeoutMs)

    try {
      const catalog = await kokoro.listVoices(controller.signal)
      if (timedOut || req.aborted || res.destroyed) return
      return res.json(catalog)
    } catch (err) {
      if (timedOut || req.aborted || res.destroyed) return
      const status = [400, 429, 502, 503, 504].includes(err.status) ? err.status : 502
      const error = [400, 429, 502, 503, 504].includes(err.status) ? err.message : 'Could not read voices from the local Kokoro engine'
      if (err.retryAfter) res.set('Retry-After', err.retryAfter)
      return res.status(status).json(unavailable(error))
    } finally {
      clearTimeout(timer)
      req.off('aborted', abort)
      res.off('close', abort)
      controller.abort()
      activeRequests -= 1
    }
  }

  return { handler: voices }
}

module.exports = createVoicesRoute().handler
