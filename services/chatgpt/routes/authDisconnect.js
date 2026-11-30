import { route } from '../lib/errors.js'

const authDisconnect = (pairing, oauth, turns) => route(async (request, response) => {
  response.json(await oauth.changeDevice(request.localSession, async () => {
    const result = await pairing.disconnect(request.localSession, request.body?.account_id)
    await turns.cancelSession(result.account_id, request.localSession.id)
  }))
})

export default authDisconnect
