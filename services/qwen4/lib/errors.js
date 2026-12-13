const apiError = (message, param = null, code = 'invalid_value', status = 400) => {
  const error = new Error(message)
  error.status = status
  error.param = param
  error.code = code
  return error
}

const errorEnvelope = (message, type, param = null, code = null) => {
  return { error: { message, type, param, code } }
}

module.exports = { apiError, errorEnvelope }
