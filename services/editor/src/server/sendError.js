const CODE_ERRORS = {
  ENOENT: [404, 'Not found'],
  ENOTDIR: [404, 'Not found'],
  EEXIST: [409, 'Already exists'],
  ENOTEMPTY: [409, 'Already exists'],
  EISDIR: [400, 'Not a file'],
  EINVAL: [400, 'Invalid path'],
  ENAMETOOLONG: [400, 'Name too long'],
  EACCES: [403, 'Permission denied'],
  EPERM: [403, 'Permission denied'],
}

const sendError = (res, err) => {
  if (err && err.httpStatus) {
    return res.status(err.httpStatus).json({ error: err.message, ...err.extra })
  }
  const mapped = err && CODE_ERRORS[err.code]
  if (mapped) return res.status(mapped[0]).json({ error: mapped[1] })
  console.error(err)
  res.status(500).json({ error: err && err.message ? err.message : String(err) })
}

const route = (fn) => async (req, res) => {
  try {
    await fn(req, res)
  } catch (err) {
    sendError(res, err)
  }
}

module.exports = { sendError, route }
