import { route } from '../lib/errors.js'

const storyRead = (sessions, stories) => route(async (request, response) => {
  const account = await sessions.selected(request)
  response.json(await stories.read(account, request.params.id))
})

export default storyRead
