import { route } from '../lib/errors.js'

const authSelect = oauth => route(async (request, response) => {
  response.json(await oauth.select(request.localSession, request.body?.account_id))
})

export default authSelect
