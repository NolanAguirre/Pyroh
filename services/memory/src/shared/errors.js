const httpError = (httpStatus, message) => Object.assign(new Error(message), { httpStatus })

module.exports = { httpError }
