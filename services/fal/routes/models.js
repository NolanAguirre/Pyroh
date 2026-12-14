import { createError } from '../lib/fal.js'
import createRest, { validateFields } from '../lib/rest.js'

const createModels = client => createRest(client, request => {
  const query = validateFields(request.query, ['q', 'category', 'cursor', 'limit'])
  if (query.limit !== undefined && (typeof query.limit !== 'string' || !/^[0-9]+$/.test(query.limit))) {
    throw createError(400, 'limit must be an integer from 1 to 100')
  }
  return client.searchModels({ ...query, ...(query.limit === undefined ? {} : { limit: Number(query.limit) }) })
})

export default createModels
