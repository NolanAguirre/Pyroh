import { BOARDS_QUERY, BOARD_STATUS_QUERY, useKanbanApi } from './api'
import { Children, useEffect, useMemo, useRef, useState } from 'react'
import { kanbanId } from 'prompt-triggers'
import { readRoute, routeUrl } from './navigation'
import TaskComments from './TaskComments'
import CardBlockers, { BlockerBadge } from './CardBlockers'
import TaskAttachments from './TaskAttachments'
import CardRelationships from './CardRelationships'
import CardReference from './CardReference'
import CardSessions, { CardSessionsProvider, CardSessionsWarning } from './CardSessions'
import { getCardLabel } from './cardLabels'
import CardAgentForm, { SpawnAgentButton } from './CardAgentForm'
import EpicModeActions, { EpicRunNotice } from './EpicModeActions'
import EpicExecution from './EpicExecution'
import useEpicModes from './useEpicModes'
import { createCardHierarchy } from './hierarchy'
import { AudioDictationRecovery, Button, PopupDisplay, Matrix, FormInput, DevScope, Fold, FoldTrigger, FoldContent, SplitPane, readDictationDraft, writeDictationDraft, useBrowserLocation, useMediaQuery } from 'component-library'
import useAudioDictation from '../../common/useAudioDictation'
import { COMPACT_QUERY } from '../../useAppViewport'
import { useWorkspaceApi } from '../../common/workspaceApi'
import { Icon, ICONS } from '../Session/icons'
import KanbanQuery from './KanbanQuery'
import KanbanRows from './KanbanRows'
import { statusClass, statusKey } from './statusClass'
import KanbanAssistant from './KanbanAssistant'
import useCardDrag from './useCardDrag'
import AttachmentDropCard, { rejectFileDrop } from './AttachmentDropCard'

const descriptionDraftKey = editor => `harness.kanban-description-draft:${JSON.stringify([editor.boardId, editor.kind, editor.item.id || 'new'])}`

const readDescriptionDraft = editor => {
  const original = editor.item.description || ''
  try {
    const saved = JSON.parse(readDictationDraft(descriptionDraftKey(editor), 'null'))
    return saved?.original === original && typeof saved.text === 'string' ? saved.text : original
  } catch {
    return original
  }
}

const Editor = ({ devId, compact, user, editor, boards, hierarchy, busy, error, onSave, onDelete, onArchive, onOpenCard, onCommentChange, onSaveAndSpawn, workspace, epicModes, epicWorkspace, epicRun, onRunEpic, onOpenSession, popup }) => {
  const api = useWorkspaceApi()
  const [title, setTitle] = useState(editor.item.title || '')
  const draftKey = descriptionDraftKey(editor)
  const [description, setDescriptionState] = useState(() => readDescriptionDraft(editor))
  const descriptionRef = useRef(description)
  const setDescription = (value, requireSaved = false) => {
    writeDictationDraft(draftKey, JSON.stringify({ original: editor.item.description || '', text: value }), requireSaved)
    descriptionRef.current = value
    setDescriptionState(value)
  }
  const appendDictation = text => {
    if (text.trim()) setDescription([descriptionRef.current.trim(), text].filter(Boolean).join(' '), true)
  }
  const [boardId, setBoardId] = useState(editor.boardId || '')
  const [columnId, setColumnId] = useState(editor.item.columnId || '')
  const savedColumnId = useRef(editor.item.columnId)
  useEffect(() => {
    const previous = savedColumnId.current
    savedColumnId.current = editor.item.columnId
    setColumnId(current => current === previous ? editor.item.columnId : current)
  }, [editor.item.columnId])
  const [parentId, setParentId] = useState(editor.item.parentId || '')
  const [epic, setEpic] = useState(Boolean(editor.item.epic))
  const dictation = useAudioDictation({
    scopeKey: editor.item.id || 'new',
    contextKey: 'card-description',
    enabled: editor.kind === 'card' && !busy,
    transcribeAudio: api.transcribeAudio,
    rewriteTranscript: api.rewriteTranscript,
    onProgress: appendDictation,
    onFinal: appendDictation,
  })
  const descriptionBlocked = dictation.recording || dictation.pending || dictation.recoverable || description.length > 20000
  const columns = boards.find((board) => board.id === boardId)?.boardColumnsByBoardId.nodes || []
  const validColumn = editor.kind !== 'card' || columns.some((column) => column.id === columnId)
  const children = hierarchy.getChildren(editor.item.id)
  const epicLocked = children.length > 0
  const parents = hierarchy.getParents(editor.item.id)
  const restoreEpicFirst = editor.item.archivedAt && hierarchy.getCard(editor.item.parentId)?.archivedAt
  const unavailableParent = parentId && !parents.some((card) => card.id === parentId)
  const noun = editor.kind === 'boardColumn' ? 'column' : editor.kind
  // Modes run the saved card, so an unsaved epic has nothing to run yet.
  const savedEpic = Boolean(editor.item.id && editor.item.epic)
  const epicHint = !savedEpic ? 'Save this card as an epic to run it.'
    : editor.item.archivedAt ? 'Restore this epic to run it.'
      : !epicWorkspace ? 'This board has no workspace, so the epic cannot be run from here.'
        : epicModes && !epicModes.length ? 'No mode for running epics is allowed in this workspace.' : ''
  return (
    <DevScope id={devId} state={{ mode: editor.kind, item: editor.item.id || undefined, busy: busy || undefined }}>
    <div role="dialog" aria-modal="true" aria-label={`${editor.item.id ? 'Edit' : 'New'} ${noun}`}>
    {error && <DevScope id="ddju0kr"><p role="alert" className="kanban__error kanban__editor-error">{error}</p></DevScope>}
    <form onSubmit={(event) => {
      event.preventDefault()
      if (!busy && !descriptionBlocked && title.trim() && validColumn) onSave({ title: title.trim(), description, columnId, parentId: parentId || null, epic: epicLocked || epic })
    }}>
      {editor.kind !== 'card' && <h2>{editor.item.id ? `Edit ${noun}` : `New ${noun}`}</h2>}
      {editor.kind === 'card' && <CardReference card={editor.item} />}
      <fieldset disabled={busy}>
        <label className={editor.kind === 'card' ? 'kanban__editor-title' : undefined}>Title<DevScope id="ox3tq2n"><input autoFocus={!compact || !editor.item.id} required maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} /></DevScope></label>
        {editor.kind === 'card' && <>
          {editor.item.id && <CardSessions card={editor.item} />}
          {editor.item.id && <CardBlockers card={editor.item} user={user} busy={busy} onChange={onCommentChange} onOpenCard={onOpenCard} />}
          {savedEpic && epicWorkspace?.id && <EpicExecution key={`${epicWorkspace.id}:${editor.boardId}:${editor.item.id}`} workspaceId={epicWorkspace.id} modes={epicModes} epicId={editor.item.id} boardId={editor.boardId} onOpenSession={onOpenSession} />}
          <DevScope id="dw8r404"><label>Description<textarea rows={7} maxLength={20000} placeholder="Add a little more detail…" value={description} onChange={(event) => setDescription(event.target.value)} /></label></DevScope>
          <div className="kanban__description-actions row">
            <Button type="button" size="sm" variant={dictation.recording ? 'danger' : 'secondary'}
              onClick={dictation.toggle} disabled={dictation.pending || dictation.recoverable || !dictation.supported}
              onPointerDown={dictation.prepareMicrophone}
              aria-pressed={dictation.recording} aria-busy={dictation.pending} devId="kbdescriptionvoice">
              <Icon d={ICONS.mic} />{dictation.recording ? 'Stop and transcribe' : 'Dictate description'}
            </Button>
            {(dictation.recording || dictation.pending) && <Button type="button" size="sm" variant="secondary" onClick={dictation.discard} devId="kbdescriptiondiscard">Discard recording</Button>}
          </div>
          {dictation.status && <p role="status">{dictation.status}</p>}
          {dictation.error && <p className="kanban__error" role="alert">{dictation.error}</p>}
          {dictation.capture}
          <AudioDictationRecovery dictation={dictation} />
          {description.length > 20000 && <p className="kanban__error" role="alert">Shorten the description to 20,000 characters before saving.</p>}
          <div className="kanban__advanced">
            <Fold>
              <FoldTrigger devId="qa42ny7">Advanced</FoldTrigger>
              <FoldContent>
                <div className="kanban__advanced-field">
                  <label className="kanban__editor-epic">Epic<DevScope id="44zhaso"><input type="checkbox" checked={epicLocked || epic} disabled={epicLocked} onChange={(event) => setEpic(event.target.checked)} aria-describedby="kanban-epic-help" /></DevScope></label>
                  <p id="kanban-epic-help" className="kanban__advanced-hint">Only epics appear when nesting a task under a parent.</p>
                </div>
                <div className="kanban__advanced-field">
                  <label>Parent task<DevScope id="ticeqhr"><select value={parentId} onChange={(event) => setParentId(event.target.value)} aria-describedby="kanban-parent-help">
                    <option value="">No parent (root task)</option>
                    {unavailableParent && <option value={parentId} disabled>Current parent cannot be kept — remove it</option>}
                    {parents.map((card) => <option key={card.id} value={card.id}>{getCardLabel(card)} · {card.boardTitle}{card.archivedAt ? ' · Archived' : ''}</option>)}
                  </select></DevScope></label>
                  <p id="kanban-parent-help" className="kanban__advanced-hint">{children.length
                    ? 'This task has children. Remove or reassign them, including archived children, before choosing a parent.'
                    : 'Choose an epic to nest this task under it. Choose No parent to remove the relationship.'}</p>
                </div>
                <div className="kanban__advanced-pair">
                  <label>Board<DevScope id="hpkdoum"><select value={boardId} onChange={(event) => {
                    const destinationId = event.target.value
                    const destinationColumns = boards.find((board) => board.id === destinationId)?.boardColumnsByBoardId.nodes || []
                    setBoardId(destinationId)
                    setColumnId(destinationColumns[0]?.id || '')
                  }}>
                    {boards.map((board) => <option key={board.id} value={board.id}>{board.title}</option>)}
                  </select></DevScope></label>
                  <label>Column<DevScope id="ntbho75"><select className={statusClass(columns.find(column => column.id === columnId)?.title)} required disabled={!columns.length} value={validColumn ? columnId : ''} onChange={(event) => setColumnId(event.target.value)}>
                    {!validColumn && <option value="">{columns.length ? 'Choose a column' : 'No columns available'}</option>}
                    {columns.map((column) => <option key={column.id} value={column.id}>{column.title}</option>)}
                  </select></DevScope></label>
                </div>
                {!columns.length && <p className="kanban__advanced-hint" role="status">This board has no columns. Add a column to it or choose another board before saving.</p>}
              </FoldContent>
            </Fold>
          </div>
          {editor.item.id && <DevScope id="w22yyj6" state={{ card: editor.item.id }}><CardRelationships card={hierarchy.getCard(editor.item.id) || editor.item} hierarchy={hierarchy} busy={busy} onOpenCard={onOpenCard} expanded /></DevScope>}
        </>}
        {editor.kind === 'card' && (epicLocked || epic) && epicHint && <p className="kanban__advanced-hint">{epicHint}</p>}
        {editor.kind === 'card' && !epicLocked && !epic && (!description.trim() || !workspace) && <p className="kanban__advanced-hint">{!workspace ? 'Select a workspace to spawn an agent.' : 'Add a description to spawn an agent.'}</p>}
        <EpicRunNotice devId="1vur1y5" run={epicRun?.cardId === editor.item.id ? epicRun : null} onOpenSession={onOpenSession} />
        <div className="kanban__editor-actions">
          <div className="kanban__editor-options">
            {editor.item.id && <Button type="button" variant="danger" size="sm" onClick={onDelete} devId="ce03obf">Delete {noun}</Button>}
            {editor.kind === 'card' && editor.item.id && <Button type="button" variant="secondary" size="sm" disabled={Boolean(restoreEpicFirst)} onClick={onArchive} devId="ilzmmz9">{restoreEpicFirst ? 'Restore epic first' : editor.item.archivedAt ? 'Restore card' : children.length ? 'Archive epic and tasks' : 'Archive card'}</Button>}
            {editor.kind === 'card' && !epicLocked && !epic && <Button type="button" variant="secondary" size="sm" disabled={descriptionBlocked || !workspace || !title.trim() || !description.trim() || !validColumn} onClick={() => onSaveAndSpawn({ title: title.trim(), description, columnId, parentId: parentId || null, epic: epicLocked || epic })} devId="kw8vfw0">Save and spawn agent</Button>}
            {editor.kind === 'card' && savedEpic && <EpicModeActions devId="gnue29t" card={editor.item} childCount={children.length} modes={epicModes} busy={busy} onRun={onRunEpic} />}
          </div>
          <div className="kanban__editor-submit">
            <Button type="button" variant="secondary" size="sm" onClick={popup.close} devId="43vqubf">Cancel</Button>
            <Button type="submit" size="sm" disabled={descriptionBlocked || !title.trim() || !validColumn} devId="wd0pmd7">{busy ? 'Saving…' : 'Save'}</Button>
          </div>
        </div>
      </fieldset>
    </form>
    {editor.kind === 'card' && <DevScope id="oggwvfi" state={{ card: editor.item.id || undefined }}><TaskAttachments cardId={editor.item.id} busy={busy} /></DevScope>}
    {editor.kind === 'card' && (editor.item.id
      ? <TaskComments devId="d6klsew" user={user} cardId={editor.item.id} busy={busy} onChange={onCommentChange} />
      : <p className="kanban__comments-empty">Save this card to add comments.</p>)}
    {editor.kind === 'card' && editor.item.id && <p className="kanban__comments-empty kanban__created">Created by {editor.item.userByAuthorId?.name || 'Unknown author'}{editor.item.archivedAt && ' · Archived'}</p>}
    </div>
    </DevScope>
  )
}
const rememberedBoard = () => {
  try { return localStorage.getItem('kanban-board') || '' } catch { return '' }
}
// Columns load every card; ordering only applies to the active ones.
const activeCards = (column) => column.cardsByColumnId.nodes.filter((card) => !card.archivedAt)
const columnKey = (column) => column.title.trim().toLowerCase()

const ProjectMatrix = ({ devId, boards, hierarchy, busy, matchesCard, searching, getEpicModes, onRunEpic, onSelectBoard, onOpenCard, onReviewBlockers, onSpawn, onMoveCard }) => {
  const [dropTarget, setDropTarget] = useState(null)
  const { dragged, dragRef, clearDrag, getDragProps } = useCardDrag(busy, () => setDropTarget(null))
  const columns = []
  const seen = new Set()
  for (const board of boards) {
    const boardColumns = board.boardColumnsByBoardId.nodes
    for (const [index, column] of boardColumns.entries()) {
      const id = columnKey(column)
      if (seen.has(id)) continue
      // Insert custom stages before the next shared stage when possible.
      const next = boardColumns.slice(index + 1).find((item) => seen.has(columnKey(item)))
      const position = next ? columns.findIndex((item) => item.id === columnKey(next)) : columns.length
      columns.splice(position, 0, { id, title: <span className={statusClass(column.title)}>{column.title}</span> })
      seen.add(id)
    }
  }
  const rows = searching ? boards.filter((project) => project.boardColumnsByBoardId.nodes.some((column) => activeCards(column).some(matchesCard))) : boards
  const dragOver = (event, target, boardId) => {
    if (rejectFileDrop(event)) return
    const dragged = dragRef.current
    if (!dragged || busy || dragged.boardId !== boardId) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    if (dropTarget !== target) setDropTarget(target)
  }
  const dropCard = (event, project, stage, beforeCardId = null) => {
    if (rejectFileDrop(event)) return
    event.preventDefault()
    event.stopPropagation()
    const dragged = dragRef.current
    const draggedCard = dragged?.card
    const matches = project.boardColumnsByBoardId.nodes.filter((item) => columnKey(item) === stage.id)
    const stageIds = new Set(matches.map((item) => item.id))
    const beforeCard = beforeCardId ? matches.flatMap((item) => activeCards(item)).find((card) => card.id === beforeCardId) : null
    const targetColumnId = beforeCard?.columnId || matches[0]?.id
    // Dropping on the same stage background keeps the card where it is.
    const unchanged = !beforeCardId && dragged && stageIds.has(dragged.columnId)
    if (dragged && !busy && dragged.boardId === project.id && targetColumnId && dragged.id !== beforeCardId && !unchanged) {
      const sameScope = beforeCard && (beforeCard.parentId || null) === (draggedCard.parentId || null) && (draggedCard.parentId || beforeCard.epic === draggedCard.epic)
      onMoveCard(dragged.id, targetColumnId, sameScope ? beforeCard.id : null, project.id)
    }
    clearDrag()
  }
  return <Matrix rows={rows} columns={columns} rowLabel="Project" label="Projects by board column" className="kanban__project-matrix" aria-busy={busy} devId={devId} rowDevId="8xmeg3d" colDevId="vr4xa53"
    renderRowHeader={(project) => <Button variant="ghost" size="sm" disabled={busy} onClick={() => onSelectBoard(project.id)} devId="2w2riek">{project.title}</Button>}
    renderCell={(project, column) => {
      const matches = project.boardColumnsByBoardId.nodes.filter((item) => columnKey(item) === column.id)
      if (!matches.length) return null
      const cards = matches.flatMap((item) => activeCards(item)).filter(matchesCard)
      const countOnly = column.id === 'done'
      const cellKey = `${project.id}:${column.id}`
      return <div className={`kanban__cards kanban__matrix-cell ${dropTarget === cellKey ? 'kanban__drop-target' : ''}`} onDragOver={(event) => dragOver(event, cellKey, project.id)} onDrop={(event) => dropCard(event, project, column)}>
        <span className="kanban__matrix-card-count">{cards.length} cards</span>
        {cards.filter(card => !countOnly || hierarchy.getBlockerCount(card.id)).map((card) => <DevScope key={card.id} id="b9bhybr" state={{ card: card.id }}>
          <AttachmentDropCard cardId={card.id} busy={busy} className={`kanban__task-card ${dragged?.id === card.id ? 'kanban__dragging' : ''} ${dropTarget === card.id ? 'kanban__drop-before' : ''}`} {...getDragProps({ id: card.id, boardId: project.id, columnId: card.columnId, card })} onDragOver={(event) => dragOver(event, card.id, project.id)} onDrop={(event) => dropCard(event, project, column, card.id)}>
            <CardReference card={card} />
            <DevScope id="20wmwyd">
              <button className="kanban__card-content" draggable={!busy} disabled={busy} onClick={() => onOpenCard(project.id, card)}><span>{card.title}</span>{card.description && <small>{card.description}</small>}<small>By {card.userByAuthorId?.name || 'Unknown author'}</small></button>
            </DevScope>
            <BlockerBadge card={card} count={hierarchy.getBlockerCount(card.id)} busy={busy} onReview={onReviewBlockers} />
            <CardSessions card={card} />
            <CardRelationships card={card} hierarchy={hierarchy} busy={busy} onOpenCard={onOpenCard} />
            <div className="kanban__card-actions"><SpawnAgentButton card={card} busy={busy} onSpawn={onSpawn} /><EpicModeActions devId="8qmap3v" card={card} childCount={hierarchy.getChildren(card.id).length} modes={getEpicModes(card)} busy={busy} onRun={onRunEpic} /></div>
          </AttachmentDropCard>
        </DevScope>)}
      </div>
    }} />
}
const BoardLayout = ({ scoped, compact, menuRef, label, children }) => {
  if (scoped) return Children.toArray(children)[1]
  if (compact) {
    const [sidebar, main] = Children.toArray(children)
    return <>
      <details ref={menuRef} className="kanban__board-menu">
        <summary>Boards · {label}</summary>
        {sidebar}
      </details>
      {main}
    </>
  }
  return <SplitPane devId="7tb882x" defaultSize={236} minSize={200} maxSize={480} storageKey="kanban-sidebar-width" stackBelow={760} stackedSize="auto">{children}</SplitPane>
}

const cardPositions = board => board.boardColumnsByBoardId.nodes.map(column =>
  [column.id, ...column.cardsByColumnId.nodes.map(card => card.id)].join(',')).join('|')

const BoardWorkspace = ({ devId, user, onSwitchUser, allBoards, openBlockers, scopedBoardId = '', workspaceId, workspace, workspaces = [], providers = [], onCreated, onOpenSession }) => {
  const { client, archiveCard, mutate, moveCard, moveColumn, moveTask, moveEpicRow, restoreCard, saveCard } = useKanbanApi()
  const api = useWorkspaceApi()
  const { url, navigate } = useBrowserLocation()
  const compact = useMediaQuery(COMPACT_QUERY)
  const menuRef = useRef(null)
  const [scopedTaskId, setScopedTaskId] = useState('')
  const route = scopedBoardId
    ? { boardId: scopedBoardId, taskId: scopedTaskId, view: 'board', invalid: false }
    : readRoute(url)
  const { view } = route
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const matchesCard = (card) => !query || `${getCardLabel(card)}\n${card.description || ''}`.toLowerCase().includes(query)
  const boards = allBoards.nodes
  const hierarchy = useMemo(() => createCardHierarchy(boards, openBlockers.nodes), [boards, openBlockers])
  const board = route.invalid ? null : route.boardId
    ? boards.find((item) => item.id === route.boardId) || null
    : boards.find((item) => item.id === rememberedBoard()) || boards[0] || null
  const activeId = board?.id || ''
  const [saving, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const refreshBoard = async () => {
    setRefreshing(true)
    // Each KanbanQuery displays its own error and retry action.
    await client.refresh().catch(() => {})
    setRefreshing(false)
  }
  const [spawning, setSpawning] = useState(false)
  const [reviewCard, setReviewCard] = useState(null)
  const [spawnTarget, setSpawnTarget] = useState(null)
  const [agentNotice, setAgentNotice] = useState('')
  const [epicRun, setEpicRun] = useState(null)
  const epicAttempt = useRef(null)
  const busy = saving || spawning
  const currentData = useRef({ boards, hierarchy })
  currentData.current = { boards, hierarchy }
  const [error, setError] = useState('')
  const [editorKind, setEditorKind] = useState('')
  const [editorId, setEditorId] = useState('')
  const [newCard, setNewCard] = useState({})
  const setEditor = (value) => {
    setEditorKind(value?.kind || '')
    setEditorId(value?.item?.id || '')
    setNewCard(value?.item || {})
  }
  const mutationLock = useRef(false)
  // Agent moves happen outside the browser. Only fetch full board data when cards move.
  useEffect(() => {
    if (!board || view === 'matrix') return
    const saved = cardPositions(board)
    let closed = false
    let timer
    const refreshMoves = async () => {
      try {
        if (document.hidden || mutationLock.current) return
        const { boardById } = await client.read(BOARD_STATUS_QUERY, { id: board.id })
        if (!closed && !mutationLock.current && boardById && cardPositions(boardById) !== saved) await client.refresh()
      } catch {
        // Keep the last board during a temporary connection failure.
      } finally {
        if (!closed) timer = setTimeout(refreshMoves, 4000)
      }
    }
    timer = setTimeout(refreshMoves, epicRun || agentNotice ? 1000 : 4000)
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [client, board, view, epicRun, agentNotice])
  const columns = board?.boardColumnsByBoardId.nodes || []
  const task = route.taskId ? columns.flatMap((column) => column.cardsByColumnId.nodes).find((card) => card.id === route.taskId) : null
  const localItem = editorKind === 'board' ? boards.find((item) => item.id === editorId) : columns.find((item) => item.id === editorId)
  const localEditor = editorKind ? { kind: editorKind, item: localItem || newCard, boardId: activeId } : null
  const editor = route.taskId ? (task ? { kind: 'card', item: task, boardId: activeId } : null) : localEditor
  const routeError = route.invalid ? 'This page could not be found.' : route.boardId && !board
    ? 'This board could not be found.' : route.taskId && !task ? 'This task could not be found on this board.' : ''
  const visibleBoards = view === 'matrix' ? boards : board ? [board] : []
  const cardCount = visibleBoards.reduce((total, item) => total + item.boardColumnsByBoardId.nodes.reduce((count, column) => count + activeCards(column).length, 0), 0)
  const matchingCount = visibleBoards.reduce((total, item) => total + item.boardColumnsByBoardId.nodes.reduce((count, column) => count + activeCards(column).filter(matchesCard).length, 0), 0)
  const fullPageUrl = new URL(routeUrl(url, { boardId: activeId, taskId: route.taskId }))
  if (workspaceId) fullPageUrl.searchParams.set('workspace', workspaceId)
  // A board's externalId is the id of the workspace it belongs to.
  const boardWorkspace = (boardId) => {
    const externalId = boards.find((item) => item.id === boardId)?.externalId
    if (!externalId) return null
    const ownerId = api.tag(externalId)
    return workspaces.find((item) => item.id === ownerId) || (workspace?.id === ownerId ? workspace : null)
  }
  const epicOwner = (card) => {
    const item = card?.id ? hierarchy.getCard(card.id) : null
    return item?.epic ? boardWorkspace(item.boardId) : null
  }
  // Only the workspaces that own an epic on the boards in view are queried.
  const epicWorkspaceIds = [...new Set(visibleBoards.flatMap((item) => item.boardColumnsByBoardId.nodes.flatMap((column) =>
    column.cardsByColumnId.nodes.map((card) => epicOwner(card.epic ? card : { id: card.parentId })?.id))).filter(Boolean))].sort()
  const epicModes = useEpicModes(epicWorkspaceIds)
  const getEpicModes = (card) => {
    const owner = epicOwner(card)
    return owner ? epicModes[owner.id] : undefined
  }

  useEffect(() => {
    if (scopedBoardId) return
    const id = board?.id || ''
    try { localStorage.setItem('kanban-board', id) } catch { /* Storage is optional. */ }
  }, [board?.id, scopedBoardId])
  useEffect(() => {
    if (!scopedBoardId && !route.invalid && !route.boardId && board) {
      navigate(routeUrl(url, { boardId: board.id, view }), { replace: true })
    }
  }, [url.href, board?.id, route.invalid, route.boardId, view, navigate, scopedBoardId])
  useEffect(() => {
    setEditor(null)
    setReviewCard(null)
    setError('')
  }, [url.href])
  const navigateTo = (state, options) => {
    if (menuRef.current) menuRef.current.open = false
    setEditor(null)
    setError('')
    if (scopedBoardId && (!state.boardId || state.boardId === scopedBoardId)) {
      setScopedTaskId(state.taskId || '')
      return
    }
    // Related tasks on another board open the full page, outside this popup.
    navigate(routeUrl(url, { boardId: activeId, view, ...state }), options)
  }
  const closeEditor = () => {
    setEditor(null)
    setError('')
    if (route.taskId) navigateTo({})
  }
  const change = async (operation, { close = false, boardId } = {}) => {
    if (mutationLock.current) return
    mutationLock.current = true
    setBusy(true)
    setError('')
    try {
      const result = await operation()
      // Do not redirect a user who navigated away while the mutation was pending.
      if (window.location.href === url.href) {
        if (result?.createBoard?.board?.id) navigateTo({ boardId: result.createBoard.board.id, view: 'board' })
        else if (result?.deleteBoard) {
          const deletedId = result.deleteBoard.board?.id
          if (deletedId === activeId) navigateTo({ boardId: boards.find((item) => item.id !== deletedId)?.id || '' }, { replace: true })
        }
        else if (close) {
          if (boardId && boardId !== activeId && !scopedBoardId) navigateTo({ boardId }, { replace: true })
          else closeEditor()
        }
      }
      return result
    } catch (failure) {
      setError(failure.message)
    } finally {
      mutationLock.current = false
      setBusy(false)
    }
  }
  const selectBoard = (id) => {
    navigateTo({ boardId: id, view: 'board' })
  }
  const reviewBlockers = card => {
    if (mutationLock.current) return
    setError('')
    setReviewCard(card)
  }
  const openEditor = (kind, item = {}, boardId = activeId) => {
    setError('')
    if (kind === 'card' && item.id) navigateTo({ boardId, taskId: item.id })
    else setEditor({ kind, item })
  }
  const validateSpawn = (card, currentBoards) => {
    if (card.epic) throw new Error('Epic execution is not supported. Spawn an agent for a non-epic task.')
    const sourceBoard = currentBoards.find((item) => item.boardColumnsByBoardId.nodes.some((column) => column.id === card.columnId))
    if (!sourceBoard) throw new Error('The card’s board could not be found.')
    const sourceColumns = sourceBoard.boardColumnsByBoardId.nodes
    const source = sourceColumns.find((column) => column.id === card.columnId)
    if (statusKey(source.title) !== 'todo') return
    const target = sourceColumns.find(column => statusKey(column.title) === 'progress')
    if (!target) throw new Error('Add an In progress column to this board before spawning an agent.')
  }
  const getSpawnContext = (savedCard) => {
    const current = currentData.current
    const card = current.hierarchy.getCard(savedCard.id)
    if (!card) throw new Error('The card could not be found.')
    if (!card.description?.trim()) throw new Error('Add and save a description before spawning an agent.')
    validateSpawn(card, current.boards)
    const board = current.boards.find((item) => item.id === card.boardId)
    const parent = current.hierarchy.getCard(card.parentId)
    return { card, board, parent }
  }
  const openSpawn = (card) => {
    if (mutationLock.current) return
    setError('')
    setAgentNotice('')
    try {
      if (!workspace) throw new Error('Select a workspace to spawn an agent.')
      if (!card.description?.trim()) throw new Error('Add and save a description before spawning an agent.')
      validateSpawn(card, boards)
      setSpawnTarget({ card, workspace, providers })
    } catch (failure) {
      setError(failure.message)
    }
  }
  const setAgentBusy = (value) => {
    mutationLock.current = value
    setSpawning(value)
  }
  // Starts an ordinary workspace session in a mode mounted on epics. The
  // prompt names the epic by card id and title for the mode to look up.
  const runEpic = async (item, mode) => {
    if (mutationLock.current) return
    setError('')
    setAgentNotice('')
    setEpicRun(null)
    const card = hierarchy.getCard(item.id)
    const owner = epicOwner(card)
    const label = mode.sendLabel || mode.label || mode.id
    if (!card?.epic || card.archivedAt) return setError('This card is not an active epic.')
    if (!(currentData.current.hierarchy.getChildren(card.id).length > 0)) return setError('This epic has no child tasks to prepare.')
    if (!owner) return setError('This board has no workspace, so the epic cannot be run from here.')
    const key = `${owner.id}:${card.id}:${mode.id}`
    setAgentBusy(true)
    try {
      // A retry after a failed start reuses the session the first attempt created.
      const session = epicAttempt.current?.key === key ? epicAttempt.current.session
        : (await api.createSession({ workspaceId: owner.id })).session
      epicAttempt.current = { key, session }
      if (!(currentData.current.hierarchy.getChildren(card.id).length > 0)) return setError('This epic has no child tasks to prepare.')
      const prompt = [`Epic card ${card.id}: ${card.title}`, kanbanId(card.id)].filter(Boolean).join('\n')
      const result = await api.run(session.id, { mode: mode.id, prompt })
      epicAttempt.current = null
      const started = result?.session || session
      if (workspace && started.workspaceId === workspace.id) onCreated?.(started, { stay: true })
      setEpicRun({ cardId: card.id, title: card.title, label, workspaceId: started.workspaceId || owner.id, sessionId: started.id })
    } catch (failure) {
      setError(`${label} could not start: ${failure.message}`)
    } finally {
      setAgentBusy(false)
    }
  }
  const save = async ({ title, description, columnId, parentId, epic }, { spawn = false } = {}) => {
    const draftKey = descriptionDraftKey(editor)
    if (spawn && (epic || hierarchy.getChildren(editor.item.id).length)) {
      setError('Epic execution is not supported. Spawn an agent for a non-epic task.')
      return
    }
    if (spawn && !description?.trim()) {
      setError('Add a description before spawning an agent.')
      return
    }
    const destination = editor.kind === 'card' ? boards.find((board) => board.boardColumnsByBoardId.nodes.some((column) => column.id === columnId)) : null
    const result = await change(() => {
      const { kind, item } = editor
      if (kind === 'card') {
        if (!destination) throw new Error('Choose a board with a valid column before saving.')
        if (parentId) {
          const parent = hierarchy.getCard(parentId)
          if (!parent || parent.id === item.id || parent.parentId || !parent.epic) throw new Error('Choose an epic as the parent, or remove the parent.')
          if (hierarchy.getChildren(item.id).length) throw new Error('A task with children, including archived children, cannot have a parent.')
        }
        if (!epic && hierarchy.getChildren(item.id).length) throw new Error('A task with children must stay an epic.')
        return saveCard(item, title, description, columnId, user.id, destination.id, parentId, Boolean(epic))
      }
      const type = kind === 'board' ? 'Board' : 'BoardColumn'
      if (item.id) return mutate(`update${type}ById`, `Update${type}ByIdInput`, { id: item.id, [`${kind}Patch`]: { title } }, undefined, kind === 'board' ? undefined : activeId)
      return mutate(`create${type}`, `Create${type}Input`, { [kind]: { title, ...(kind === 'boardColumn' ? { boardId: activeId } : {}) } }, undefined, kind === 'board' ? undefined : activeId)
    }, { close: true, boardId: destination?.id })
    if (result) writeDictationDraft(draftKey, '')
    if (spawn && result) {
      const card = result.saveCardWithParent?.card || result.createCard?.card
      if (card) openSpawn(card)
      else setError('The card was saved, but could not be loaded to spawn an agent. Open it and try again.')
    }
    return result
  }
  const remove = ({ kind, item }) => {
    const noun = kind === 'boardColumn' ? 'column' : kind
    const contents = kind === 'board' ? ' and all its columns and cards' : kind === 'boardColumn' ? ' and all its cards' : ''
    const children = kind === 'card' && hierarchy.getChildren(item.id).length ? ' Its children will become root tasks.' : ''
    if (!window.confirm(`Delete ${noun} “${item.title}”${contents}? This cannot be undone.${children}`)) return
    const type = kind === 'boardColumn' ? 'BoardColumn' : kind === 'board' ? 'Board' : 'Card'
    change(() => mutate(`delete${type}ById`, `Delete${type}ByIdInput`, { id: item.id }, undefined, kind === 'board' ? undefined : editor?.boardId || activeId), { close: true })
  }
  // Archived cards leave the column order; restoring appends them to the end.
  const toggleArchive = (card, options) => change(() => (card.archivedAt ? restoreCard : archiveCard)(card.id, editor?.boardId || activeId), options)
  return (
    <DevScope id={devId} state={{ board: activeId, busy }}>
      <CardSessionsProvider onOpenSession={onOpenSession} paused={spawning || refreshing}>
        <div className="kanban__workspace">
          <BoardLayout scoped={Boolean(scopedBoardId)} compact={compact} menuRef={menuRef} label={view === 'matrix' ? 'Matrix' : board?.title || 'Choose a board'}>
          <DevScope id="j56xrh1">
          <aside className="kanban__sidebar" inert={Boolean(editor || spawnTarget || reviewCard)}>
            <div className="kanban__brand"><span aria-hidden="true">▥</span> Kanban</div>
            <div className="kanban__board-views" role="group" aria-label="Workspace view">
              <Button variant={view === 'board' ? 'primary' : 'ghost'} size="sm" aria-pressed={view === 'board'} disabled={busy} onClick={() => navigateTo({ view: 'board' })} devId="707ej5f">Board</Button>
              <Button variant={view === 'matrix' ? 'primary' : 'ghost'} size="sm" aria-pressed={view === 'matrix'} disabled={busy} onClick={() => navigateTo({ view: 'matrix' })} devId="mclggxw">Matrix</Button>
            </div>
            <div className="kanban__sidebar-heading">Your boards <span>{boards.length}</span></div>
            <nav aria-label="Boards">
              {boards.map((item) => <DevScope key={item.id} id="p9u300x" state={{ board: item.id }}>
                <div className={`kanban__board-item ${view === 'board' && item.id === activeId ? 'kanban__active' : ''}`}>
                  <button className="kanban__board-link" aria-current={view === 'board' && item.id === activeId ? 'page' : undefined} disabled={busy} onClick={() => selectBoard(item.id)}>
                    <span aria-hidden="true">▤</span><span>{item.title}</span>
                  </button>
                  <div className="kanban__board-item-actions">
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => openEditor('board', item)} aria-label={`Edit ${item.title}`} devId="wl6e4hr">
                      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
                    </Button>
                    <Button variant="danger" size="sm" disabled={busy} onClick={() => remove({ kind: 'board', item })} aria-label={`Delete ${item.title}`} devId="dv3k1xt">
                      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M19 6l-1 14H6L5 6" /></svg>
                    </Button>
                  </div>
                </div>
              </DevScope>)}
            </nav>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => openEditor('board')} devId="5f2y536">+ New board</Button>
            <div className="kanban__sidebar-footer"><span>Signed in as <strong>{user.name}</strong></span><Button variant="secondary" size="sm" disabled={busy} onClick={onSwitchUser} devId="yen2yfb">Switch user</Button></div>
          </aside>
          </DevScope>
          <main className="kanban__main" inert={Boolean(editor || spawnTarget || reviewCard)} onDragOver={rejectFileDrop} onDrop={rejectFileDrop}>
            <DevScope id="u4npszy"><header className="kanban__board-header">
              <div className="kanban__eyebrow">{scopedBoardId ? board?.title || 'Workspace board' : `MY WORKSPACE / ${view === 'matrix' ? 'MATRIX' : 'BOARD'}`}</div>
              <DevScope id="86i9hrw"><FormInput type="search" className="kanban__search" field={{ value: search, onChange: (event) => setSearch(event.target.value) }} aria-label={view === 'matrix' ? 'Search cards across all projects' : 'Search cards on this board'} placeholder={view === 'matrix' ? 'Search all projects’ cards…' : 'Search this board’s cards…'} /></DevScope>
              <span role="status">{busy ? 'Saving…' : query ? `${matchingCount} of ${cardCount} cards` : `${cardCount} cards`}</span>
              <BlockerBadge count={hierarchy.getBoardBlockerCount(visibleBoards)} />
              <Button variant="ghost" size="sm" disabled={busy || refreshing} onClick={refreshBoard}>{refreshing ? 'Refreshing…' : 'Refresh board'}</Button>
              {!routeError && <KanbanAssistant key={view === 'matrix' ? 'matrix' : activeId} board={view === 'matrix' ? null : board} boards={boards} workspaceId={scopedBoardId ? workspaceId : undefined} />}
              {scopedBoardId && <Button devId="u0xllzl" variant="ghost" size="sm" disabled={busy} onClick={onSwitchUser}>Switch user</Button>}
              {scopedBoardId && board && <DevScope id="2nhp82l"><a className="kanban__expand" href={fullPageUrl.href} aria-label={`Open ${board.title} full page`}>Full page <span aria-hidden="true">↗</span></a></DevScope>}
            </header></DevScope>
            {error && !editor && !reviewCard && <div className="kanban__error-banner" role="alert">{error}<Button variant="secondary" size="sm" disabled={busy} onClick={() => setError('')} devId="vva6h9m">Dismiss</Button></div>}
            <CardSessionsWarning />
            {agentNotice && <p role="status">{agentNotice}</p>}
            {!editor && <EpicRunNotice devId="2ipxb5p" run={epicRun} onOpenSession={onOpenSession} />}
            {routeError && <div className="kanban__error-banner" role="alert">{routeError}</div>}
            {query && matchingCount === 0 && <p className="kanban__search-empty" role="status">No matching cards. Try another search or clear the search.</p>}
            {!board && !error && !routeError && <div className="kanban__empty-state"><span aria-hidden="true">▥</span><h2>A little space to get things done.</h2><p>Create a board for your next project.</p><Button onClick={() => openEditor('board')} devId="gh69869">Create a board</Button></div>}
            {view === 'matrix' && boards.length > 0 && <ProjectMatrix devId="dg0n347" boards={boards} hierarchy={hierarchy} busy={busy} matchesCard={matchesCard} searching={Boolean(query)} getEpicModes={getEpicModes} onRunEpic={runEpic} onReviewBlockers={reviewBlockers} onSelectBoard={selectBoard} onSpawn={openSpawn} onOpenCard={(boardId, item) => openEditor('card', item, boardId)} onMoveCard={(cardId, columnId, beforeCardId, boardId) => change(() => moveCard(cardId, columnId, beforeCardId, boardId))} />}
            {view === 'board' && board && <KanbanRows key={board.id} board={board} compact={compact} hierarchy={hierarchy} busy={busy} searching={Boolean(query)} matchesCard={matchesCard}
              getEpicModes={getEpicModes} onRunEpic={runEpic} onReviewBlockers={reviewBlockers}
              onSpawn={openSpawn} onOpenCard={(boardId, item) => openEditor('card', item, boardId)} onNewCard={(item) => openEditor('card', item)}
              onEditColumn={(column) => openEditor('boardColumn', column)} onNewColumn={() => openEditor('boardColumn')}
              onMoveColumn={(columnId, beforeColumnId) => change(() => moveColumn(columnId, beforeColumnId, activeId))} onArchive={toggleArchive}
              onMoveCard={(cardId, columnId, beforeCardId) => change(() => moveCard(cardId, columnId, beforeCardId, activeId))}
              onMoveTask={(cardId, columnId, parentId, beforeCardId) => change(() => moveTask(cardId, columnId, parentId, beforeCardId, activeId))}
              onDemoteEpic={id => change(() => mutate('updateCardById', 'UpdateCardByIdInput', { id, cardPatch: { epic: false } }, undefined, activeId))}
              onMoveEpic={(epicId, beforeEpicId) => change(() => moveEpicRow(activeId, epicId, beforeEpicId))} />}
          </main>
          </BoardLayout>
          <PopupDisplay backdropDevId="v3varah" closeDevId="dhzhr12" contentDevId="tsk9wm9" devId="2foeazy" isOpen={Boolean(editor)} close={() => { if (!busy) closeEditor() }} lockScroll={!scopedBoardId} panelClassName="kanban__editor">
            {editor ? <Editor devId="z22w4qd" compact={compact} user={user} key={`${editor.kind}-${editor.item.id || 'new'}`} editor={editor} boards={boards} hierarchy={hierarchy} busy={busy} error={error} workspace={workspace} epicModes={getEpicModes(editor.item)} epicWorkspace={epicOwner(editor.item)} epicRun={epicRun} onRunEpic={runEpic} onOpenSession={onOpenSession} onSave={save} onSaveAndSpawn={(values) => save(values, { spawn: true })} onDelete={() => remove(editor)} onArchive={() => toggleArchive(editor.item, { close: !editor.item.archivedAt })} onOpenCard={(boardId, item) => openEditor('card', item, boardId)} onCommentChange={change} /> : <span />}
          </PopupDisplay>
          <PopupDisplay devId="kbreview" isOpen={Boolean(reviewCard)} close={() => reviewBlockers(null)} lockScroll={!scopedBoardId} panelClassName="kanban__editor kanban__review-panel">
            {reviewCard && <CardBlockers card={reviewCard} user={user} busy={busy} error={error} onChange={change} />}
          </PopupDisplay>
          <PopupDisplay devId="kbspawn" isOpen={Boolean(spawnTarget)} close={() => { if (!mutationLock.current) setSpawnTarget(null) }} lockScroll={!scopedBoardId} panelClassName="new-session-panel">
            {spawnTarget ? <CardAgentForm key={`${spawnTarget.workspace.id}:${spawnTarget.card.id}`} {...spawnTarget} getSpawnContext={getSpawnContext} onBusyChange={setAgentBusy} onCreated={(session) => {
              onCreated?.(session, { stay: true })
              setAgentNotice(`Agent started for ${spawnTarget.card.title}.`)
              setSpawnTarget(null)
            }} /> : <span />}
          </PopupDisplay>
        </div>
      </CardSessionsProvider>
    </DevScope>
  )
}
const KanbanBoard = (props) => {
  return <KanbanQuery devId="on6tiv6" query={BOARDS_QUERY}><BoardWorkspace {...props} /></KanbanQuery>
}

export default KanbanBoard
