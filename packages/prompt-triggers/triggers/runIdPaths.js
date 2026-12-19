const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const reference = /^(vision|council)_([0-9a-f]{32})$/
export const runReferencePattern = /(?<![\p{L}\p{N}_/\\@-])(?:vision|council)_[0-9a-f]{32}(?![\p{L}\p{N}_/\\@-]|\.[\p{L}\p{N}])/gu

export const runReference = (kind, id) => ['vision', 'council'].includes(kind) && typeof id === 'string' && uuid.test(id)
  ? `${kind}_${id.replaceAll('-', '').toLowerCase()}`
  : null

export const decodeRunReference = value => {
  const match = typeof value === 'string' && reference.exec(value)
  if (!match) return null
  const [, kind, hex] = match
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  return { kind, id }
}

export const runIdPaths = {
  id: 'runIdPaths',
  label: 'Vision and council run paths',
  description: 'Appends the run file path and includes transcript directories for Vision runs.',
  scope: 'message',
  patterns: [new RegExp(runReferencePattern.source + String.raw`(?!\s+/\S)`, 'gu')],
}
