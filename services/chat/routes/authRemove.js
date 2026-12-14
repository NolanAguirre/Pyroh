import { route } from '../lib/errors.js'

const authRemove = oauth => route(async (request, response) => {
  response.json(await oauth.remove(request.localSession, request.body?.account_id))
})

export default authRemove
