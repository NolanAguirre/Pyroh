const prompts = require('../prompts')
const kanban = require('../harness/kanban')
const provenance = require('./provenance')
const { findKanbanReferences } = require('./triggers')

const ticketFields = item => ({
  id: item.id,
  referenceNumber: item.referenceNumber,
  reference: item.reference,
  title: item.title,
  description: item.description,
})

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
      const ticket = { ...ticketFields(item), boardId: item.boardId,
        ...(item.tasks ? { tasks: item.tasks.map(ticketFields) } : {}) }
      const rendered = prompts.renderWithProvenance('kanbanReferences', { ticket: JSON.stringify(ticket) }, session.provider, context)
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

module.exports = { expandKanbanReferences }
