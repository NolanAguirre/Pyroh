import { route } from '../lib/errors.js'

const authPairingCreate = pairing => route(async (request, response) => {
  response.status(201).json(await pairing.create(request.localSession, request.body?.account_id, request.socket.remoteAddress))
})

export default authPairingCreate
