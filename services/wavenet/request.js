const createRequest = (req, res) => {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  req.once('aborted', cancel)
  res.once('close', cancel)
  if (req.aborted || res.destroyed) cancel()
  const release = () => {
    req.removeListener('aborted', cancel)
    res.removeListener('close', cancel)
  }
  return { signal: controller.signal, release }
}

module.exports = createRequest
