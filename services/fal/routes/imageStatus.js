import createRest, { validateFields } from '../lib/rest.js'

const createImageStatus = client => createRest(client, request => {
  const query = validateFields(request.query, ['model', 'request_id'])
  return client.getImageGeneration(query.model, query.request_id)
})

export default createImageStatus
