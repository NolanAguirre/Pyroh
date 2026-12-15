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

const errorResponse = (err) => {
  if (err && err.httpStatus) {
    return { status: err.httpStatus, body: { error: err.message, ...err.extra } }
  }
  const mapped = err && CODE_ERRORS[err.code]
  if (mapped) return { status: mapped[0], body: { error: mapped[1] } }
  console.error(err)
  return { status: 500, body: { error: err && err.message ? err.message : String(err) } }
}

const sendError = (res, err) => {
  const { status, body } = errorResponse(err)
  return res.status(status).json(body)
}

const route = (fn) => async (req, res) => {
  try {
    await fn(req, res)
  } catch (err) {
    sendError(res, err)
  }
}

module.exports = { errorResponse, sendError, route }
