import { route } from '../lib/errors.js'

const auth = oauth => route(async (request, response) => {
  response.json(await oauth.status(request.localSession))
})

export default auth
