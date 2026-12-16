export const deadlineMs = 5000
export const maxSecretBytes = 65536
export const tokenBytes = 32
export const imports = ['add', 'replace', 'rotate']
export const adminActions = [...imports, 'metadata', 'revoke', 'remove', 'rewrap']

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
const purposeName = value => typeof value === 'string' && /^[a-z][a-z0-9._:-]{0,127}$/.test(value)

export const validBinding = (action, binding) => {
  if (!binding || Object.getPrototypeOf(binding) !== Object.prototype) return false
  const { providerId, accountId, purpose, credentialId, revision, newWork } = binding
  const fields = ['providerId', 'purpose', 'accountId', 'credentialId', 'revision', 'newWork']
  if (Object.keys(binding).some(key => !fields.includes(key) || binding[key] === undefined)) return false
  if (!uuid(providerId) || !purposeName(purpose)) return false
  if (action === 'bind' && newWork === true) {
    return (accountId === undefined || uuid(accountId)) && credentialId === undefined && revision === undefined
  }
  if (newWork !== undefined || !uuid(accountId)) return false
  if (action === 'add') return credentialId === undefined && revision === undefined
  if (!uuid(credentialId)) return false
  if (action === 'bind' || action === 'metadata') return revision === undefined
  return Number.isSafeInteger(revision) && revision > 0 && revision <= 2147483647
}

export const errors = new Map([
  ['invalid_request', 400],
  ['access_denied', 403],
  ['credential_unavailable', 409],
  ['credential_use_failed', 503],
  ['storage_unavailable', 503],
  ['credentials_unavailable', 503]
])
