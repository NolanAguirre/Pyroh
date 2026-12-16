const prompts = require('../prompts')
const kanban = require('../harness/kanban')
const config = require('../config')
const provenance = require('./provenance')
const { findKanbanReferences, findKanbanIds, epicHeader, kanbanId } = require('./triggers')
const { getKanbanSnapshot } = require('../../../../packages/prompt-triggers/kanbanTickets.js')

const boardRestricted = session => session.internalRole === 'kanban-assistant' || session.toolScope === 'kanban'

const snapshotSections = (session, context, promptId, ticket, identity) => {
  const scope = boardRestricted(session) ? ' on the selected board' : ''
  const contents = Array.isArray(ticket.tasks)
    ? `This epic and all ${ticket.tasks.length} direct child tasks${scope} are already included, including archived tasks. Each card has its title, description, column and top-level comments.`
    : 'This task already includes its title, definition (description), column and top-level comments.'
  const rendered = prompts.renderWithProvenance(promptId, { contents, ticket: JSON.stringify(ticket) }, session.provider, context)
  // A customized template that omits the ticket must not consume the reference.
  if (!rendered.sections.some(part => part.kind === 'context' && part.label === 'ticket' && part.text)) return []
  return rendered.sections.map(part => ({ ...part, promptId, ...identity }))
}

const expandKanbanIds = async (session, context, prompt, { preview = false } = {}) => {
  const incoming = context.triggerText ?? prompt.triggerText ?? prompt.originalText ?? prompt.text
  const launchId = [...incoming.matchAll(epicHeader)][0]?.[1].toLowerCase()
  const existing = new Set(prompt.sections.filter(part => part.promptId === 'kanbanIds').map(part => part.itemId))
  const ids = (launchId && context.mode === 'epic' ? [launchId] : [...new Set([launchId, ...findKanbanIds(incoming)])])
    .filter(id => id && !existing.has(id))
  if (!ids.length) return []
  if (preview) return [provenance.section('context', 'Kanban ID preview',
    `Kanban context will be resolved when sent: ${ids.map(kanbanId).join(', ')}.`)]

  const scoped = boardRestricted(session)
  const boardId = scoped ? session.kanbanTarget?.boardId : undefined
  if (scoped && !boardId) return []
  const sections = []
  for (const itemId of ids) {
    let ticket
    try {
      ticket = await getKanbanSnapshot({ publicUrl: config.publicUrl, itemId, boardId, signal: context.signal })
    } catch {
      context.signal?.throwIfAborted()
      sections.push(provenance.section('context', 'Kanban snapshot unavailable',
        `Harness could not load the complete Kanban snapshot for ${itemId}. If needed, read an epic with one kanban_get_epic call including tasks.`))
      continue
    }
    if (ticket) sections.push(...snapshotSections(session, context, 'kanbanIds', ticket, { itemId }))
  }
  return sections
}

const expandKanbanReferences = async (session, context, prompt, { preview = false } = {}) => {
  const incoming = context.triggerText ?? prompt.triggerText ?? prompt.originalText ?? prompt.text
  const existing = new Set(prompt.sections.filter(part => part.promptId === 'kanbanReferences')
    .map(part => part.referenceNumber).filter(Number.isInteger))
  const once = prompts.includeOncePerReference('kanbanReferences', session.provider, context)
  const included = new Set(once ? context.appliedKanbanReferences || [] : [])
  const numbers = [...new Set(findKanbanReferences(incoming).map(match => match.referenceNumber))]
    .filter(number => !existing.has(number) && !included.has(number))
  if (!numbers.length) return []
  if (preview) return [provenance.section('context', 'Kanban reference preview',
    `Kanban context will be resolved when sent: ${numbers.map(number => `Harness ${number}`).join(', ')}.`)]

  // Match the current workspace or the authenticated Kanban assistant target.
  // A reference never creates a missing board or broadens a selected board.
  let board
  try { ({ board } = await kanban.getWorkspaceKanban({ sessionId: session.id }, { create: false })) }
  catch { return [] }
  if (!board) return []
  const parts = await Promise.all(numbers.map(async referenceNumber => {
    try {
      const item = await kanban.getReference({ referenceNumber, boardId: board.id, scoped: boardRestricted(session), signal: context.signal })
      if (!item) return []
      return snapshotSections(session, context, 'kanbanReferences', item, { referenceNumber })
    } catch {
      context.signal?.throwIfAborted()
      // Missing cards and failed/incomplete pagination can be retried next time.
      return []
    }
  }))
  return parts.flat()
}

module.exports = { expandKanbanReferences, expandKanbanIds }
