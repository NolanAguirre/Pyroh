import { route } from '../lib/errors.js'

const authDisconnect = pairing => route(async (request, response) => {
  response.json(await pairing.disconnect())
})

export default authDisconnect
