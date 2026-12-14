import { route } from '../lib/errors.js'

const authPairingCreate = pairing => route(async (request, response) => {
  response.status(201).json(await pairing.create())
})

export default authPairingCreate
