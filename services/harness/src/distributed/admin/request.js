const { validateContract } = require('../contracts/protocol')
const { CONTENT_ACTIONS } = require('../identity/access')
const { validInboundCredential, validPeerEndpoint } = require('../identity/trust')

const operations = ['spawn', 'status', 'follow_up', 'stop', 'cancel', 'answer', 'deliver_result']
const actions = ['replay', ...CONTENT_ACTIONS.map(action => `content_${action}`)]
const permissions = allowed => values => Array.isArray(values) && values.length <= allowed.length &&
  values.every(value => allowed.includes(value)) && new Set(values).size === values.length

const matches = schema => value => {
  if (typeof value !== 'string') return false
  try {
    validateContract(schema, value)
    return true
  } catch {
    return false
  }
}

const fields = {
  peerId: matches('uuid'),
  remoteWorkspaceId: matches('uuid'),
  workspaceId: matches('uuid'),
  localWorkspaceId: value => matches('localId')(value) && /^w_[a-zA-Z0-9_]+$/.test(value),
  registerOnly: value => value === true,
  alias: matches('alias'),
  workspaceAlias: matches('alias'),
  credential: matches('digest'),
  operations: permissions(operations),
  actions: permissions(actions),
  allowPrivateContent: value => typeof value === 'boolean',
  enabled: value => typeof value === 'boolean',
}

const inputErrors = new Set(['invalid_contract', 'untrusted_peer', 'workspace_denied', 'id_conflict'])
const badRequest = (res, reason) => res.status(400).json({ error: reason })

const adminRoute = (bodyFields, handler, validators = fields) => (req, res) => {
  for (const [key, value] of Object.entries(req.params)) {
    if (!fields[key](value)) return badRequest(res, `invalid_${key}`)
  }
  const body = req.body
  if (bodyFields.length) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return badRequest(res, 'invalid_body')
    if (Object.keys(body).some(key => !bodyFields.includes(key))) return badRequest(res, 'unknown_field')
    for (const key of bodyFields) {
      if (!Object.hasOwn(body, key) || !validators[key](body[key])) return badRequest(res, `invalid_${key}`)
    }
  } else if (req.get('transfer-encoding') || Number(req.get('content-length')) > 0 || (body && Object.keys(body).length)) {
    return badRequest(res, 'unexpected_body')
  }

  try {
    return handler(req, res)
  } catch (error) {
    if (inputErrors.has(error.code)) return badRequest(res, error.code)
    throw error
  }
}

const inboundRoute = (bodyFields, handler) => adminRoute(bodyFields, handler, {
  ...fields, credential: validInboundCredential, endpoint: validPeerEndpoint,
})

module.exports = { adminRoute, inboundRoute, badRequest, operations, actions }
