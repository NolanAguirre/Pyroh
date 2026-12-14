import createRest, { jsonBody, validateFields } from '../lib/rest.js'

const createImages = client => [
  ...jsonBody,
  createRest(client, request => {
    const body = validateFields(request.body, ['model', 'input'])
    return client.generateImage(body.model, body.input)
  }, 202)
]

export default createImages
