const { randomUUID } = require('node:crypto')
const { constants } = require('node:buffer')
const { DEFAULTS, canonicalJson, contentDigest, contractError } = require('../contracts')
const { hash, validateManifest, chunkInfo, demand } = require('../content/manifest')
const { createHello } = require('../peers/protocol')
const blobs = require('../http/blobs')
const { load } = require('../flag')

const privateFile = (sourcePeerId, relativePath, value) => {
  const bytes = Buffer.from(canonicalJson(value))
  const chunks = []
  let offset = 0
  while (offset < bytes.length) {
    chunks.push(hash(bytes.subarray(offset, offset + DEFAULTS.chunkBytes)))
    offset += DEFAULTS.chunkBytes
  }
  const sha256 = hash(bytes)
  const document = { entries: [{ fileId: randomUUID(), relativePath, byteLength: bytes.length, sha256, chunks }] }
  const manifest = Buffer.from(canonicalJson(document))
  const ref = { sourcePeerId, manifestId: randomUUID(), visibility: 'private',
    byteLength: manifest.length, sha256: hash(manifest) }
  validateManifest(ref, document)
  const save = async () => {
    await blobs.put(sha256, bytes)
    await blobs.put(ref.sha256, manifest)
  }
  return { ref, save, byteLength: bytes.length }
}

// Never serialize a native question record. It can contain an answer,
// lifecycle history and other private fields even after the initial read.
const display = question => {
  if (question.secret === true) return { secret: true }
  const { secret, question: text, options, allowFreeText, allowMultiple } = question
  demand(secret === false && typeof text === 'string' && Array.isArray(options) &&
    options.every(item => typeof item === 'string') && typeof allowFreeText === 'boolean' &&
    typeof allowMultiple === 'boolean', 'Invalid question')
  return { secret, question: text, options, allowFreeText, allowMultiple }
}

const prepareQuestion = async (mapping, question) => {
  const { identities, peerId } = load('runtime').services()
  const { remoteParent, target, localWorkspaceId, ancestry } = mapping
  const policy = identities.publicConfiguration().mappings.find(item => item.enabled &&
    item.peerId === remoteParent.peerId && item.localWorkspaceId === localWorkspaceId &&
    item.remoteWorkspaceId === ancestry.parent.workspaceId && item.targetAlias === target.workspaceAlias)
  demand(policy?.allowPrivateContent && ['replay', 'content_manifest', 'content_read', 'content_finalize']
    .every(action => policy.actions.includes(action)), 'Question export denied', 'workspace_denied')
  const file = privateFile(peerId, 'question.json', display(question))
  await file.save()
  identities.grantLocalContent({ mappingId: policy.id, recipientPeerId: remoteParent.peerId,
    ref: file.ref, actions: ['manifest', 'read', 'finalize'] })
  return file.ref
}

const exportQuestion = async (auth, input) => {
  demand(input && Object.keys(input).length === 3 &&
    ['hello', 'eventId', 'eventSha256'].every(key => Object.hasOwn(input, key)), 'Invalid question lookup')
  const { controlLedger, identities } = load('runtime').services()
  const request = controlLedger.questionExport(auth, input)
  identities.authorizeContent(auth, request)
  const transfers = require('../content/transfers')
  const document = await transfers.documentFor(request)
  await transfers.create(auth, { request, document })
  controlLedger.questionExport(auth, input)
  identities.authorizeContent(auth, request)
  return { document }
}

const readQuestion = async (event, authorize) => {
  const { peerId } = load('runtime').services()
  const ref = event.payload.content
  demand(ref?.visibility === 'private' && ref.sourcePeerId === event.owner.peerId, 'Wrong question origin')
  const request = require('../http/client').questionRequest(ref.sourcePeerId, authorize)
  const { json } = await request({ method: 'POST', path: '/api/peer/content/questions',
    json: { hello: createHello(peerId, Date.now()), eventId: event.id, eventSha256: contentDigest(event) } },
  ref.byteLength + 128)
  const document = json?.document
  const { byteLength } = validateManifest(ref, document)
  const [entry] = document.entries
  demand(document.entries.length === 1 && entry.relativePath === 'question.json' &&
    byteLength <= constants.MAX_STRING_LENGTH, 'Invalid question file')
  const base = '/api/peer/content/' + ref.manifestId
  const parts = []
  for (const index of entry.chunks.keys()) {
    const chunk = chunkInfo(document, entry.fileId, index)
    const { body } = await request({ path: base + '/chunks/' + entry.fileId + '/' + index }, chunk.byteLength)
    demand(body.length === chunk.byteLength && hash(body) === chunk.sha256, 'Invalid question chunk')
    parts.push(body)
  }
  const bytes = Buffer.concat(parts)
  demand(hash(bytes) === entry.sha256, 'Invalid question content')
  const result = await request({ method: 'POST', path: base + '/finalize', json: {} })
  demand(result.json?.id === ref.manifestId && result.json.state === 'complete' &&
    result.json.proof?.manifestSha256 === ref.sha256, 'Question transfer incomplete')
  return display(JSON.parse(bytes.toString('utf8')))
}

const validAnswer = (question, value) => !question.secret &&
  (typeof value === 'string' || question.allowMultiple && Array.isArray(value) &&
    value.length > 0 && value.every(item => typeof item === 'string')) &&
  (question.allowFreeText !== false || question.options.includes(value))

const prepareAnswer = (peerId, value) => {
  if (Buffer.byteLength(canonicalJson(value)) > DEFAULTS.maxEnvelopeBytes) {
    throw contractError('Answer exceeds the command size limit', 'answer_too_large')
  }
  return privateFile(peerId, 'answer.json', { answer: value })
}

const readAnswer = async command => {
  const content = command.payload.answer
  demand(content.sourcePeerId === command.issuer.peerId && content.visibility === 'private', 'Wrong answer origin')
  const bytes = await load('content').readCommandContent(command, {
    content, relativePath: 'answer.json', maxBytes: DEFAULTS.maxEnvelopeBytes,
  })
  demand(bytes.length + Buffer.byteLength(canonicalJson(command)) <= DEFAULTS.maxEnvelopeBytes, 'Oversized answer')
  try {
    const { answer } = JSON.parse(bytes.toString('utf8'))
    demand(bytes.equals(Buffer.from(canonicalJson({ answer }))), 'Invalid answer')
    return answer
  } catch {
    throw contractError('Invalid answer', 'content_invalid')
  }
}

module.exports = { prepareQuestion, exportQuestion, readQuestion, validAnswer, prepareAnswer, readAnswer }
