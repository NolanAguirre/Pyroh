import { failure, route } from '../lib/errors.js'
import { putWorkspaceMcpLink } from '../lib/workspace-mcp-links.js'
import { workspaceMcpRegistration } from '../lib/workspace-mcp-registration.js'

const workspaceMcpPut = oauth => route(async (request, response) => {
  const registration = await workspaceMcpRegistration(request, oauth)
  const encoded = request.body.token
  const token = typeof encoded === 'string' && encoded.length === 43 ? Buffer.from(encoded, 'base64url') : null
  if (token?.length !== 32 || token.toString('base64url') !== encoded) {
    throw failure(400, 'Invalid workspace MCP token')
  }
  await putWorkspaceMcpLink({ ...registration, token })
  response.json({ ok: true })
})

export default workspaceMcpPut
