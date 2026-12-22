import { route } from '../lib/errors.js'
import { deleteWorkspaceMcpLink } from '../lib/workspace-mcp-links.js'
import { workspaceMcpRegistration } from '../lib/workspace-mcp-registration.js'

const workspaceMcpDelete = oauth => route(async (request, response) => {
  const registration = await workspaceMcpRegistration(request, oauth)
  await deleteWorkspaceMcpLink(registration)
  response.json({ ok: true })
})

export default workspaceMcpDelete
