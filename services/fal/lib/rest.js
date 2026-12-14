import express from 'express'
import { createError, isObject } from './fal.js'

export const jsonBody = [
  (request, response, next) => {
    if (!request.is('application/json')) return response.status(415).json({ error: 'Send uncompressed application/json' })
    return next()
  },
  express.json({ limit: '2mb', inflate: false, strict: false })
]

export const validateFields = (value, allowed) => {
  if (!isObject(value)) throw createError(400, 'Arguments must be a JSON object')
  if (Object.keys(value).some(key => !allowed.includes(key))) throw createError(400, `Allowed fields: ${allowed.join(', ')}`)
  return value
}

const createRest = (client, operation, status = 200) => {
  return async (request, response) => {
    response.set('Cache-Control', 'no-store')
    try {
      return response.status(status).json(await operation(request))
    } catch (error) {
      return response.status(error.status || 500).json(client.errorPayload(error))
    }
  }
}

export default createRest
