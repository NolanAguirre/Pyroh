const { searchLan } = require('../discovery')

module.exports = (req, res) => {
  const site = req.get('sec-fetch-site')
  if (site && site !== 'same-origin') return res.sendStatus(403)
  if (req.get('accept') !== 'text/event-stream') return res.sendStatus(406)
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  })
  res.flushHeaders()
  const heartbeat = setInterval(() => res.write(': searching\n\n'), 15000)
  const unsubscribe = searchLan(event => {
    res.write(`data: ${JSON.stringify(event)}\n\n`)
    if (event.done || event.error) res.end()
  })
  res.once('close', () => {
    clearInterval(heartbeat)
    unsubscribe()
  })
}
