import { route } from '../lib/errors.js'

const authPairingRedeem = pairing => route(async (request, response) => {
  response.json(await pairing.redeem())
})

export default authPairingRedeem
