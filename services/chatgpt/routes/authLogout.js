import { route } from '../lib/errors.js'

const authLogout = oauth => route(async (request, response) => {
  response.json(await oauth.logout(request.localSession))
})

export default authLogout
