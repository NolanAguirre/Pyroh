import { failure, route } from '../lib/errors.js'
import { putWorkspaceMcpLink } from '../lib/workspace-mcp-links.js'
import { workspaceMcpRegistration } from '../lib/workspace-mcp-registration.js'

const workspaceMcpPut = oauth => route(async (request, response) => {
  const registration = await workspaceMcpRegistration(request, oauth)
  const token = request.body.token
  if (typeof token !== 'string' || token.length !== 43 || Buffer.from(token, 'base64url').toString('base64url') !== token) {
    throw failure(400, 'Invalid workspace MCP token')
  }
  await putWorkspaceMcpLink({ ...registration, token: Buffer.from(token, 'base64url') })
  response.json({ ok: true })
})

export default workspaceMcpPut
