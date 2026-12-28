const { PROTOCOL, contentDigest } = require('../contracts')
const { demand, same } = require('./state')
const { activePeer, authenticate, commandRequest, findMapping, contentGrant } = require('./access')
const { verifiedSource, targetPermission } = require('./delivery')
const { workspaceIdentity } = require('./entities')

const actions = Object.freeze(['manifest', 'chunk', 'finalize', 'read', 'materialize'])
const commandGrant = (command, content) => ({
  commandSha256: contentDigest(command), recipientPeerId: command.owner.peerId, content, actions,
})
const requestFor = (command, content) => {
  const request = commandRequest(command)
  demand(same(command.protocol, PROTOCOL) && command.owner.epoch === 1 &&
    command.owner.peerId === request.targetPeerId && content.sourcePeerId === request.peerId &&
    request.refs.some(ref => same(ref, content)), 'workspace_denied', 'Expected a direct command reference')
  return request
}
const manifestRequest = (command, content, targetAlias, outgoing) => ({
  id: content.manifestId, content, targetAlias, action: 'manifest',
  workspaceId: outgoing ? command.issuer.workspaceId : command.target.workspaceId,
  remoteWorkspaceId: outgoing ? command.target.workspaceId : command.issuer.workspaceId,
})
const checkExport = (state, mapping, request, required, writeDir) => {
  for (const action of required) {
    demand(findMapping(state, { ...request, peerId: mapping.peerId, action: `content_${action}` }, writeDir) === mapping,
      'workspace_denied', 'Content export changed')
  }
  demand(request.content.visibility !== 'private' || mapping.allowPrivateContent,
    'workspace_denied', 'Private content is not allowed')
}

const createCommandGrants = ({ transaction, writeDir, saveContentGrant }) => {
  // A retry can reuse an exact grant, never restore a revocation, widen an
  // existing policy or invalidate tickets by bumping the grant revision.
  const existingGrant = (state, mapping, ref) => state.content.find(item =>
    item.mappingId === mapping.id && item.ref.manifestId === ref.manifestId)
  const ensureGrant = (state, mapping, ref, recipientPeerId, create) => {
    if (create && !existingGrant(state, mapping, ref)) {
      saveContentGrant(state, { mappingId: mapping.id, ref, recipientPeerId, actions }, ref.sourcePeerId)
    }
    for (const action of actions) contentGrant(state, mapping, ref, action)
  }

  const outgoing = (state, peer, command, ref, create) => {
    requestFor(command, ref)
    targetPermission(state, peer, command, writeDir)
    // The destination alias names the other installation's export. Resolve
    // the reciprocal source export locally, never from HTTP caller input.
    const matches = state.mappings.filter(item => item.enabled && item.peerId === peer.peerId &&
      item.remoteWorkspaceId === command.target.workspaceId &&
      workspaceIdentity(state, item.localWorkspaceId).workspaceId === command.issuer.workspaceId &&
      item.actions.includes('content_manifest'))
    demand(matches.length === 1, 'workspace_denied', 'A unique reciprocal content export is required')
    const [mapping] = matches
    const request = manifestRequest(command, ref, mapping.targetAlias, true)
    checkExport(state, mapping, request, ['manifest', 'read', 'finalize'], writeDir)
    ensureGrant(state, mapping, ref, peer.peerId, create)
    return request
  }

  // Trusted local issuer only. No network operation or remote credential is
  // needed to stage permission before submitting the immutable command.
  const grantCommandContent = command => transaction(state => {
    const { refs, targetPeerId } = commandRequest(command)
    const peer = activePeer(state, targetPeerId)
    return refs.map(ref => outgoing(state, peer, command, ref, true))
  })
  const commandContentExport = (auth, command, ref) => transaction(state =>
    outgoing(state, authenticate(state, auth), command, ref, false))

  const incoming = (state, exchange, command, ref) => {
    const { page, peer } = verifiedSource(state, exchange)
    const scope = requestFor(command, ref)
    demand(page.items.some(item => item.envelope === command) && scope.peerId === peer.peerId &&
      scope.targetPeerId === state.peerId, 'untrusted_peer', 'Command does not belong to this pull')
    const mapping = findMapping(state, scope, writeDir)
    const request = manifestRequest(command, ref, scope.targetAlias, false)
    checkExport(state, mapping, request, actions, writeDir)
    return { mapping, request }
  }
  const prepareCommandPull = (exchange, command, ref) => transaction(state => {
    const { mapping, request } = incoming(state, exchange, command, ref)
    const grant = existingGrant(state, mapping, ref)
    if (grant) ensureGrant(state, mapping, ref, state.peerId, false)
    return { request, mappingId: mapping.id, revision: mapping.revision, grantRevision: grant?.revision ?? null }
  })
  const importCommandGrant = handle => transaction(state => {
    const { exchange, command, ref, scope } = require('../http/client').verifiedContent(handle)
    const { mapping, request } = incoming(state, exchange, command, ref)
    demand(mapping.id === scope.mappingId && mapping.revision === scope.revision && same(request, scope.request),
      'workspace_denied', 'Content policy changed during pull')
    demand(scope.grantRevision === null || existingGrant(state, mapping, ref)?.revision === scope.grantRevision,
      'workspace_denied', 'Content grant changed during pull')
    ensureGrant(state, mapping, ref, state.peerId, true)
    return request
  })
  return { grantCommandContent, commandContentExport, prepareCommandPull, importCommandGrant }
}

module.exports = { createCommandGrants, commandGrant }
