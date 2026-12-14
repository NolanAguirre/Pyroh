import createRest, { validateFields } from '../lib/rest.js'

const createModelSchema = client => createRest(client, request => {
  const query = validateFields(request.query, ['model'])
  return client.getModelSchema(query.model)
})

export default createModelSchema
