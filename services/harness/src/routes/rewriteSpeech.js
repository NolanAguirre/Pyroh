const { rewriteText } = require('../harness/speechRewrite')

const rewriteSpeech = async (req, res) => {
  if (typeof req.body?.text !== 'string' || req.body.text.length > 100000) {
    return res.status(400).json({ error: 'text must be a string of up to 100000 characters' })
  }
  const controller = new AbortController()
  const abort = () => { if (!res.writableEnded) controller.abort() }
  req.once('aborted', abort)
  res.once('close', abort)
  try {
    const text = await rewriteText(req.body.text, { signal: controller.signal })
    if (!res.destroyed) res.set('Cache-Control', 'no-store').json({ text })
  } catch (error) {
    if (!res.destroyed) res.status(502).json({ error: error.message })
  } finally {
    req.removeListener('aborted', abort)
    res.removeListener('close', abort)
  }
}

module.exports = rewriteSpeech
