import { route } from '../lib/errors.js'

const authPairingRedeem = (pairing, oauth) => route(async (request, response) => {
  response.json(await oauth.changeDevice(request.localSession, () => pairing.redeem(request.localSession, request.body?.code, request.socket.remoteAddress)))
})

export default authPairingRedeem
