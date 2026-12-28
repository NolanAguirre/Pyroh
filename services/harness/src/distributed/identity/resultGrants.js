const { PROTOCOL, contentDigest, validateContract } = require('../contracts')
const { demand, same } = require('./state')
const { activePeer, findMapping, contentGrant } = require('./access')
const { workspaceIdentity } = require('./entities')

const actions = ['manifest', 'chunk', 'finalize', 'read', 'materialize']
const grantFor = event => ({ eventSha256: contentDigest(event), recipientPeerId: event.payload.parent.peerId,
  content: event.payload.content, actions })

const reciprocal = (state, parent, child) => {
  const matches = state.mappings.filter(item => item.enabled && item.peerId === child.peerId &&
    item.remoteWorkspaceId === child.workspaceId && item.actions.includes('content_manifest') &&
    workspaceIdentity(state, item.localWorkspaceId).workspaceId === parent.workspaceId)
  demand(matches.length === 1, 'workspace_denied', 'Expected one reciprocal result mapping')
  return matches[0]
}

// The inbound bearer belongs only to the serving side. A pull handle
// proves the recipient saw the exact grant over the pinned connection.
const resultSource = (state, proof) => {
  const { trust, event } = proof
  const peer = activePeer(state, event.owner.peerId)
  demand(peer.outboundCredential && same(require('./delivery').stamp(state, peer), trust),
    'untrusted_peer', 'Result source changed')
  return peer
}

const createResultGrants = ({ transaction, writeDir, saveContentGrant }) => {
  const scopeFor = (state, event, outgoing, create) => {
    validateContract('event', { sequence: '1', ...event })
    const { child, parent, content: ref } = event.payload
    demand(event.type === 'completion' && same(event.protocol, PROTOCOL) && event.owner.epoch === 1 &&
      ref?.visibility === 'private' && ref.sourcePeerId === child.peerId &&
      parent?.peerId !== child.peerId && (outgoing ? child : parent).peerId === state.peerId,
    'workspace_denied', 'Expected direct private result')
    const local = outgoing ? child : parent
    const remote = outgoing ? parent : child
    activePeer(state, remote.peerId)
    if (!outgoing) {
      demand(state.targets.some(target => target.enabled && target.peerId === child.peerId &&
        target.workspaceId === child.workspaceId && target.workspaceAlias === event.target.workspaceAlias &&
        workspaceIdentity(state, target.localWorkspaceId).workspaceId === parent.workspaceId &&
        target.operations.includes('spawn')), 'workspace_denied', 'Result target revoked')
    }
    const targetAlias = outgoing ? event.target.workspaceAlias : reciprocal(state, parent, child).targetAlias
    const request = { id: ref.manifestId, action: 'manifest', content: ref, targetAlias,
      workspaceId: local.workspaceId, remoteWorkspaceId: remote.workspaceId }
    const find = action => findMapping(state, { ...request, peerId: remote.peerId, action }, writeDir)
    const mapping = find('content_manifest')
    demand(mapping.allowPrivateContent, 'workspace_denied', 'Private results denied')
    for (const action of outgoing ? ['read', 'finalize'] : actions) find('content_' + action)
    const prior = state.content.find(item => item.mappingId === mapping.id && item.ref.manifestId === ref.manifestId)
    // Never replace, re-enable or widen a grant on retry.
    if (!prior && create) saveContentGrant(state, { mappingId: mapping.id, ref,
      recipientPeerId: parent.peerId, actions }, child.peerId)
    if (prior || create) {
      for (const action of actions) contentGrant(state, mapping, ref, action)
    }
    return { request, mappingId: mapping.id, revision: mapping.revision, grantRevision: prior?.revision ?? null }
  }
  const grantResultContent = event => transaction(state => scopeFor(state, event, true, true).request)
  const prepareResultPull = event => transaction(state => scopeFor(state, event, false, false))
  const importResultGrant = handle => transaction(state => {
    const proof = require('../http/client').verifiedContent(handle)
    resultSource(state, proof)
    const { event, scope } = proof
    const current = scopeFor(state, event, false, false)
    demand(same(current, scope), 'workspace_denied', 'Result policy changed during pull')
    return scopeFor(state, event, false, true).request
  })
  const withResultRead = (event, request, consume) => transaction(state => {
    const scope = scopeFor(state, event, false, false)
    demand(scope.grantRevision !== null && same(scope.request, request), 'workspace_denied', 'Missing result grant')
    return consume()
  })
  return { grantResultContent, prepareResultPull, importResultGrant, withResultRead }
}

module.exports = { grantFor, reciprocal, resultSource, createResultGrants }
