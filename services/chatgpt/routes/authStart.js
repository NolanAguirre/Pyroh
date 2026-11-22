import { route } from '../lib/errors.js'

const authStart = oauth => route(async (request, response) => {
  response.json(await oauth.start(request.localSession, request.body?.account_id))
})

export default authStart
