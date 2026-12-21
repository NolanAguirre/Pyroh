import { Button } from 'component-library'
import { kanbanId } from 'prompt-triggers'
import api from '../../api'
import NewSessionForm from '../NewSessionForm'
import CardReference from './CardReference'

const createTaskPrompt = ({ card, board, parent }, workspace) => {
  const context = {
    workspace: { id: workspace.id, name: workspace.name, cwd: workspace.cwd },
    board: {
      id: board.id,
      title: board.title,
      columns: board.boardColumnsByBoardId.nodes.map((column) => ({ id: column.id, title: column.title })),
    },
    card: {
      id: card.id,
      title: card.title,
      description: card.description,
      columnId: card.columnId,
      parentId: card.parentId || null,
      epic: card.epic,
    },
    parent: parent ? { id: parent.id, title: parent.title, description: parent.description, boardId: parent.boardId, boardTitle: parent.boardTitle } : null,
  }
  return [
    'Work on the exact non-epic Kanban item identified below. Its title and description define the task. Parent details provide context only and do not authorize work on the whole epic or other cards.',
    'Use the existing workspace checkout and follow the workspace and user instructions.',
    kanbanId(card.id),
    'Kanban context at launch:',
    JSON.stringify(context, null, 2),
    `Start from the supplied snapshot for ${card.id}, including its comments. Only if the snapshot is missing, read the card and its comments with kanban_get_item and kanban_list_item_comments. Before reporting completion, use kanban_get_item to check for changes. Use explicit boardId ${board.id} for board reads. If the card has moved, use its current board and column. Follow list pagination until next is null. Harness manages card status. Do not move cards.`,
    'If the card is now an epic, archived, missing, or its scope has materially changed, stop and report the issue rather than executing stale instructions. Epic execution is deferred.',
    `Use kanban_add_item_comment with itemId ${card.id} and body containing your report to leave a visible comment in this card's existing Comments section. Describe what was implemented and what was actually verified. If work remains outside this session's scope, is blocked, or requires user verification, comment on this same item with the remaining work and next steps. Do not replace the card description with the report. Comments do not change card status. If a comment write has an uncertain outcome, use kanban_list_item_comments with this itemId and follow next.offset until next is null before retrying to avoid duplicate comments.`,
    'Do not claim that tests, builds, or verification ran unless they did. Follow any instruction that reserves verification for the user. Distinguish implementation complete from acceptance verified. If a Kanban reporting tool fails, say so in the session response without claiming the card was updated.',
  ].filter(Boolean).join('\n\n')
}

export const SpawnAgentButton = ({ card, busy, onSpawn }) => {
  if (card.epic) return null
  return <Button type="button" variant="ghost" size="sm" disabled={busy} aria-label={`Spawn agent for ${card.title}`} onClick={() => onSpawn(card)}>Spawn agent</Button>
}

const CardAgentForm = ({ card, workspace, providers, getSpawnContext, onCreated, onBusyChange, popup }) => {
  const afterCreate = async (session) => {
    const context = getSpawnContext(card)
    await api.run(session.id, {
      prompt: createTaskPrompt(context, workspace),
      mode: 'agent',
      kanbanTask: { boardId: context.board.id, itemId: context.card.id },
    })
  }

  if (card.epic) return <p role="alert">Epic execution is not supported. Spawn an agent for a non-epic task.</p>
  return <div role="dialog" aria-modal="true" aria-label={`Spawn agent for ${card.title}`}>
    <CardReference card={card} />
    <p>{card.title}</p>
    <NewSessionForm devId="kbspawnform" workspace={workspace} providers={providers} title="Spawn agent" submitLabel="Spawn agent" afterCreate={afterCreate} reuseSessionOnRetry onBusyChange={onBusyChange} onCreated={onCreated} popup={popup} />
  </div>
}

export default CardAgentForm
