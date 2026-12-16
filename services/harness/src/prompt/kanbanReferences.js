const prompts = require('../prompts')
const kanban = require('../harness/kanban')
const config = require('../config')
const provenance = require('./provenance')
const { findKanbanReferences, findKanbanIds, epicHeader, kanbanId } = require('./triggers')
const { getKanbanSnapshot } = require('../../../../packages/prompt-triggers/kanbanTickets.js')

const expandKanbanIds = async (session, context, prompt, { preview = false } = {}) => {
  const incoming = context.triggerText ?? prompt.triggerText ?? prompt.originalText ?? prompt.text
  const launchId = context.mode === 'epic' ? [...incoming.matchAll(epicHeader)][0]?.[1].toLowerCase() : null
  const existing = new Set(prompt.sections.filter(part => part.promptId === 'kanbanIds').map(part => part.itemId))
  const ids = (launchId ? [launchId] : findKanbanIds(incoming)).filter(id => !existing.has(id))
  if (!ids.length) return []
  if (preview) return [provenance.section('context', 'Kanban ID preview',
    `Kanban context will be resolved when sent: ${ids.map(kanbanId).join(', ')}.`)]

  const scoped = session.internalRole === 'kanban-assistant' || session.toolScope === 'kanban'
  const boardId = scoped ? session.kanbanTarget?.boardId : undefined
  if (scoped && !boardId) return []
  const sections = []
  for (const itemId of ids) {
    try {
      const snapshot = await getKanbanSnapshot({
        publicUrl: config.publicUrl, itemId, boardId, preparation: itemId === launchId, signal: context.signal,
      })
      if (!snapshot) continue
      const rendered = prompts.renderWithProvenance('kanbanIds', { ticket: JSON.stringify(snapshot.ticket) }, session.provider, context)
      if (!rendered.sections.some(part => part.kind === 'context' && part.label === 'ticket' && part.text)) continue
      if (snapshot.context) rendered.sections.push(provenance.section('context', 'Epic columns and comments', JSON.stringify(snapshot.context)))
      sections.push(...rendered.sections.map(part => ({ ...part, promptId: 'kanbanIds', itemId })))
    } catch {
      context.signal?.throwIfAborted()
      // Keep the original ID available for a tool lookup if the API is offline.
    }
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
      const item = await kanban.getReference({ referenceNumber, boardId: board.id })
      if (!item) return []
      const rendered = prompts.renderWithProvenance('kanbanReferences', { ticket: JSON.stringify(item) }, session.provider, context)
      // A customized template can omit the ticket. That must not consume it.
      if (!rendered.sections.some(part => part.kind === 'context' && part.label === 'ticket' && part.text)) return []
      return rendered.sections.map(part => ({ ...part, promptId: 'kanbanReferences', referenceNumber }))
    } catch {
      // Missing cards and failed/incomplete pagination can be retried next time.
      return []
    }
  }))
  return parts.flat()
}

module.exports = { expandKanbanReferences, expandKanbanIds }
