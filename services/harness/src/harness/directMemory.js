const config = require('../config')
const { TRIGGERS } = require('../prompt/triggers')

const trigger = TRIGGERS.find(item => item.id === 'addMemory')
const availableFor = context => Boolean(config.memoryMcpUrl && context.memoryAllowed && context.workspaceId
  && !context.internalRole && !context.textOnly && !context.tokenOnly && ['agent', 'leader'].includes(context.mode))

// Never authorize from recalled context, task assignments or an assembled prompt.
// An overlay can narrow the trigger but cannot grant access by itself.
const requestText = prompt => {
  if (prompt.messageType !== 'user' || prompt.sections.some(part => part.epicTicket)) return ''
  const parts = prompt.sections.filter(part => !part.promptId && ['user', 'rewritten'].includes(part.kind))
  if (!parts.length) return ''
  const text = prompt.originalText ?? parts.map(part => part.text).join('')
  return trigger.patterns.some(pattern => [...text.matchAll(pattern)].some(trigger.accepts)) ? text : ''
}

const route = session => [session.workspaceId, session.id].map(encodeURIComponent).join('/')
const url = session => `${config.memoryMcpUrl}/mcp/direct/${route(session)}`
const enable = async (session, signal) => {
  const timeout = AbortSignal.timeout(3000)
  const response = await fetch(`${config.memoryMcpUrl}/internal/direct/${route(session)}/enable`, {
    method: 'POST',
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (!response.ok) throw new Error(`Could not enable memory for this session (HTTP ${response.status})`)
}

module.exports = { availableFor, requestText, url, enable }
