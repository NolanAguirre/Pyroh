import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, DevScope, Fold, FoldContent, FoldTrigger, OrderDisplay } from 'component-library'
import CardRelationships from './CardRelationships'
import CardReference from './CardReference'
import CardSessions from './CardSessions'
import { BlockerBadge } from './CardBlockers'
import { getCardLabel } from './cardLabels'
import { statusClass } from './statusClass'
import { SpawnAgentButton } from './CardAgentForm'
import EpicModeActions from './EpicModeActions'
import useCardDrag from './useCardDrag'
import AttachmentDropCard, { rejectFileDrop } from './AttachmentDropCard'

const EXPANDED_EPICS_KEY = 'harness.kanban.expanded-epics'

const useBoardScroll = (boardId, searching) => {
  const canvasRef = useRef(null)
  useLayoutEffect(() => {
    if (searching) return
    const canvas = canvasRef.current
    const key = `harness.kanban.scroll:${boardId}`
    try {
      const position = JSON.parse(localStorage.getItem(key))
      if (Number.isFinite(position?.top)) canvas.scrollTop = position.top
      if (Number.isFinite(position?.left)) canvas.scrollLeft = position.left
    } catch { /* Storage is optional. */ }

    let timer
    let pending
    const save = () => {
      clearTimeout(timer)
      if (!pending) return
      try {
        localStorage.setItem(key, JSON.stringify(pending))
      } catch { /* Storage is optional. */ }
      pending = null
    }
    const onScroll = () => {
      pending = { top: canvas.scrollTop, left: canvas.scrollLeft }
      clearTimeout(timer)
      timer = setTimeout(save, 150)
    }
    canvas.addEventListener('scroll', onScroll)
    window.addEventListener('pagehide', save)
    return () => {
      canvas.removeEventListener('scroll', onScroll)
      window.removeEventListener('pagehide', save)
      save()
    }
  }, [boardId, searching])
  return canvasRef
}

const readExpandedEpics = () => {
  try {
    const value = JSON.parse(localStorage.getItem(EXPANDED_EPICS_KEY) || '[]')
    return Array.isArray(value) ? value.filter((id) => typeof id === 'string' && id) : []
  } catch {
    return []
  }
}

const writeExpandedEpics = (ids) => {
  try {
    localStorage.setItem(EXPANDED_EPICS_KEY, JSON.stringify(ids))
  } catch { /* Storage is optional. */ }
}

const isEpicRow = (card) => card.epic && !card.parentId

const TaskTitle = ({ card, hierarchy, busy, onOpenCard, onReviewBlockers }) => {
  return <div className="kanban__task-summary">
    <button className="kanban__task-title" disabled={busy} onClick={() => onOpenCard(hierarchy.getCard(card.id).boardId, card)}>{getCardLabel(card)}</button>
    <BlockerBadge card={card} count={hierarchy.getBlockerCount(card.id)} busy={busy} onReview={onReviewBlockers} />
    <CardSessions card={card} />
  </div>
}

const CardStatus = ({ card, columns, busy, onMove }) => {
  return <label className="kanban__epic-status">Status
    <select className={statusClass(columns.find(column => column.id === card.columnId)?.title)} aria-label={`Status of ${card.title}`} value={card.columnId} disabled={busy} onChange={event => onMove(event.target.value)}>
      {columns.map(column => <option key={column.id} value={column.id}>{column.title}</option>)}
    </select>
  </label>
}

const TaskCard = ({ card, columns, onMove, hierarchy, busy, dragging, dropBefore, order, totalCount, onOpenCard, onReviewBlockers, onSpawn, onArchive, onReorder, dragProps }) => {
  return <AttachmentDropCard cardId={card.id} busy={busy} className={`kanban__task-card${dragging ? ' kanban__dragging' : ''}${dropBefore ? ' kanban__drop-before' : ''}`} {...dragProps}>
    <CardReference card={card} />
    <button className="kanban__card-content" draggable={!busy} disabled={busy} onClick={() => onOpenCard(hierarchy.getCard(card.id).boardId, card)}><span>{card.title}</span>{card.description && <small>{card.description}</small>}<small>By {card.userByAuthorId?.name || 'Unknown author'}</small></button>
    <BlockerBadge card={card} count={hierarchy.getBlockerCount(card.id)} busy={busy} onReview={onReviewBlockers} />
    <CardSessions card={card} />
    {columns && <CardStatus card={card} columns={columns} busy={busy} onMove={onMove} />}
    <CardRelationships card={card} hierarchy={hierarchy} busy={busy} onOpenCard={onOpenCard} />
    <div className="kanban__card-footer"><span className="kanban__card-hint">Drag to move</span><span className="kanban__card-actions">
      <SpawnAgentButton card={card} busy={busy} onSpawn={onSpawn} />
      <button className="kanban__icon-button" aria-label={`Archive ${card.title}`} disabled={busy} onClick={() => onArchive(card)}>Archive</button>
      <OrderDisplay id={card.id} order={order} totalCount={totalCount} updating={busy} move={onReorder} />
    </span></div>
  </AttachmentDropCard>
}

const EpicRow = ({ compact, columnCount, heading, children, ...props }) => {
  if (!compact) return <tbody><tr><th scope="row" {...props}>{heading}</th>{children}</tr></tbody>
  return <tbody>
    <tr><th scope="rowgroup" colSpan={columnCount || 1} {...props}><div className="kanban__epic-summary">{heading}</div></th></tr>
    <tr>{children}</tr>
  </tbody>
}

const KanbanRows = ({ board, compact, hierarchy, busy, searching, matchesCard, getEpicModes, onRunEpic, onOpenCard, onReviewBlockers, onSpawn, onNewCard, onEditColumn, onNewColumn, onMoveColumn, onArchive, onMoveCard, onMoveTask, onDemoteEpic, onMoveEpic }) => {
  const canvasRef = useBoardScroll(board.id, searching)
  const [collapsedIds, setCollapsedIds] = useState([])
  const [expandedEpicIds, setExpandedEpicIds] = useState(readExpandedEpics)
  const [dropTarget, setDropTarget] = useState(null)
  useEffect(() => { writeExpandedEpics(expandedEpicIds) }, [expandedEpicIds])
  const { dragged, dragRef, clearDrag, getDragProps } = useCardDrag(busy, () => setDropTarget(null))
  const columns = board.boardColumnsByBoardId.nodes
  const activeCards = (column) => column.cardsByColumnId.nodes.filter((card) => !card.archivedAt && !(card.parentId && hierarchy.getCard(card.parentId)?.archivedAt))
  const cards = columns.flatMap(activeCards)
  const rowIds = new Set(cards.flatMap((card) => isEpicRow(card) ? [card.id] : card.parentId ? [card.parentId] : []))
  const rowOrder = new Map((board.epicRowsByBoardId?.nodes || []).map((row, index) => [row.epicId, index]))
  const epics = [...rowIds].map((id) => hierarchy.getCard(id)).filter(Boolean).sort((a, b) =>
    (rowOrder.get(a.id) ?? Infinity) - (rowOrder.get(b.id) ?? Infinity) || a.id.localeCompare(b.id))
  const rows = [...epics.filter((epic) => !searching || matchesCard(epic) || cards.some((card) => card.parentId === epic.id && matchesCard(card))), null]
  const collapsed = (column) => !searching && collapsedIds.includes(column.id)
  const toggleColumn = (id) => setCollapsedIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])
  const toggleEpic = (id) => setExpandedEpicIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id])
  const dragOver = (event, target, kind) => {
    if (rejectFileDrop(event)) return
    const dragged = dragRef.current
    if (!dragged || busy || (kind && dragged.kind !== kind)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    setDropTarget(target)
  }
  const dropTask = (event, columnId, parentId, beforeCardId = null) => {
    if (rejectFileDrop(event)) return
    event.preventDefault()
    event.stopPropagation()
    const dragged = dragRef.current
    if (dragged?.kind === 'task' && !busy && dragged.id !== beforeCardId) {
      const becomesEpicRow = !parentId && hierarchy.getCard(dragged.id).epic
      onMoveTask(dragged.id, columnId, parentId, becomesEpicRow ? null : beforeCardId)
    }
    clearDrag()
  }
  const dropEpic = (event, beforeEpicId = null) => {
    if (rejectFileDrop(event)) return
    event.preventDefault()
    event.stopPropagation()
    const dragged = dragRef.current
    if (dragged?.kind === 'epic' && !busy && dragged.id !== beforeEpicId) onMoveEpic(dragged.id, beforeEpicId)
    clearDrag()
  }
  const dropStatus = (event, columnId) => {
    if (rejectFileDrop(event)) return
    event.preventDefault()
    event.stopPropagation()
    const card = hierarchy.getCard(dragRef.current?.id)
    if (card && !busy && card.boardId === board.id && !card.archivedAt && card.columnId !== columnId) onMoveCard(card.id, columnId, null)
    clearDrag()
  }
  const reorderEpic = (id, direction) => {
    const index = epics.findIndex((epic) => epic.id === id)
    onMoveEpic(id, epics[index + (direction === 'up' ? -1 : 2)]?.id || null)
  }
  const addEpic = <Button variant="ghost" size="sm" disabled={busy || !columns.length} onClick={() => onNewCard({ columnId: columns[0]?.id, epic: true })}>+ Add epic</Button>
  const addColumn = <Button variant="secondary" disabled={busy} onClick={onNewColumn}>+ Add column</Button>
  return <div ref={canvasRef} className="kanban__board-canvas kanban__board-canvas--rows" aria-busy={busy}>
    {compact && <div className="kanban__board-actions row">{addEpic}{addColumn}</div>}
    <table className="kanban__epic-table" aria-label={`${board.title}: epics and tasks by status`}>
      <thead><tr>
        {!compact && <th scope="col" className="kanban__epic-heading"><span>Epics / tasks</span>{addEpic}</th>}
        {columns.map((column, index) => <DevScope key={column.id} id="za7osji" state={{ column: column.id }}><th scope="col" className={`kanban__status-heading ${statusClass(column.title)}${collapsed(column) ? ' kanban__status-heading--collapsed' : ''}${dropTarget === column.id ? ' kanban__drop-target' : ''}`} onDragOver={(event) => dragOver(event, column.id)} onDrop={(event) => dropStatus(event, column.id)}>
          {collapsed(column) ? <button className="kanban__column-collapsed" disabled={busy} aria-label={`Expand ${column.title}`} aria-expanded="false" onClick={() => toggleColumn(column.id)}>→</button> : <div className="kanban__status-controls">
            <div className="kanban__column-heading"><h2>{column.title} <span>{activeCards(column).filter(matchesCard).length}</span></h2><button className="kanban__icon-button" disabled={busy} aria-label={`Edit ${column.title}`} onClick={() => onEditColumn(column)}>•••</button><button className="kanban__icon-button" disabled={busy} aria-label={`Collapse ${column.title}`} aria-expanded="true" onClick={() => toggleColumn(column.id)}>←</button></div>
            <div className="kanban__column-order"><button disabled={busy || index === 0} aria-label={`Move ${column.title} left`} onClick={() => onMoveColumn(column.id, columns[index - 1].id)}>←</button><button disabled={busy || index === columns.length - 1} aria-label={`Move ${column.title} right`} onClick={() => onMoveColumn(column.id, columns[index + 2]?.id || null)}>→</button></div>
          </div>}
        </th></DevScope>)}
      </tr></thead>
      {rows.map((epic) => {
        const rowKey = epic?.id || 'standalone'
        const childrenCollapsed = Boolean(epic && !expandedEpicIds.includes(epic.id))
        const childCount = epic ? hierarchy.getChildren(epic.id).length : 0
        const hasLocalTasks = epic && cards.some(card => card.parentId === epic.id)
        return <EpicRow key={rowKey} compact={compact} columnCount={columns.length}
          className={`kanban__epic-heading${dropTarget === `row:${rowKey}` ? ' kanban__drop-before' : ''}`} onDragOver={(event) => dragOver(event, `row:${rowKey}`, 'epic')} onDrop={(event) => dropEpic(event, epic?.id || null)}
          heading={epic ? <DevScope id="c27knaq" state={{ card: epic.id }}><AttachmentDropCard as="div" cardId={epic.id} busy={busy} className={`kanban__task-card kanban__epic-card${dragged?.id === epic.id ? ' kanban__dragging' : ''}`} {...getDragProps({ id: epic.id, kind: 'epic' })}>
              <CardReference card={epic} />
              <button className="kanban__card-content" draggable={!busy} disabled={busy} onClick={() => onOpenCard(epic.boardId, epic)}><small>Epic{epic.boardId !== board.id ? ` · ${epic.boardTitle}` : ''}</small><span>{epic.title}</span>{epic.description && <small>{epic.description}</small>}</button>
              <BlockerBadge card={epic} count={hierarchy.getBlockerCount(epic.id)} busy={busy} onReview={onReviewBlockers} />
              <CardSessions card={epic} />
              {epic.boardId === board.id && <CardStatus card={epic} columns={columns} busy={busy} onMove={columnId => onMoveCard(epic.id, columnId, null)} />}
              <CardRelationships card={epic} hierarchy={hierarchy} busy={busy} onOpenCard={onOpenCard} />
              <div className="kanban__card-footer"><span className="kanban__card-hint">Drag to order epics</span><span className="kanban__card-actions">
                <EpicModeActions devId="dzs2yn1" card={epic} childCount={childCount} modes={getEpicModes(epic)} busy={busy} onRun={onRunEpic} />
                {hasLocalTasks && <button className="kanban__icon-button" disabled={busy} aria-expanded={!childrenCollapsed} aria-label={`${childrenCollapsed ? 'Expand' : 'Collapse'} tasks under ${epic.title}`} onClick={() => toggleEpic(epic.id)}>{childrenCollapsed ? 'Expand' : 'Collapse'}</button>}
                {epic.boardId === board.id && childCount === 0 && <button className="kanban__icon-button" disabled={busy} aria-label={`Demote ${epic.title} to a standalone task`} onClick={() => onDemoteEpic(epic.id)}>Demote to task</button>}
                {epic.boardId === board.id && <button className="kanban__icon-button" disabled={busy} aria-label={`Archive ${epic.title}`} onClick={() => onArchive(epic)}>Archive</button>}
                <OrderDisplay id={epic.id} order={epics.findIndex((item) => item.id === epic.id) + 1} totalCount={epics.length} updating={busy} move={reorderEpic} />
              </span></div>
            </AttachmentDropCard></DevScope> : <span>Standalone tasks</span>}>
          {columns.map((column) => {
            const cellKey = `${rowKey}:${column.id}`
            const cellCards = activeCards(column).filter((card) => !isEpicRow(card) && (card.parentId || null) === (epic?.id || null))
            const visibleCards = cellCards.filter((card) => matchesCard(card) || (epic && matchesCard(epic)))
            return <td key={column.id} className={`kanban__epic-cell ${statusClass(column.title)}${collapsed(column) ? ' kanban__epic-cell--collapsed' : ''}${dropTarget === cellKey ? ' kanban__drop-target' : ''}`} onDragOver={(event) => dragOver(event, cellKey, 'task')} onDrop={(event) => dropTask(event, column.id, epic?.id || null)}>
              {collapsed(column) ? <span className="kanban__cell-count">{visibleCards.length || ''}</span> : <>
                <div className={`kanban__cards${childrenCollapsed ? ' kanban__cards--titles' : ''}`}>
                  {visibleCards.map((card) => <DevScope key={card.id} id="utp51cy" state={{ card: card.id }}>{childrenCollapsed ? <TaskTitle card={card} hierarchy={hierarchy} busy={busy} onOpenCard={onOpenCard} onReviewBlockers={onReviewBlockers} /> : <TaskCard card={card} columns={compact ? columns : null} onMove={columnId => onMoveTask(card.id, columnId, epic?.id || null, null)} hierarchy={hierarchy} busy={busy} dragging={dragged?.id === card.id} dropBefore={dropTarget === card.id} order={cellCards.findIndex((item) => item.id === card.id) + 1} totalCount={cellCards.length} onOpenCard={onOpenCard} onReviewBlockers={onReviewBlockers} onSpawn={onSpawn} onArchive={onArchive} onReorder={(id, direction) => {
                    const index = cellCards.findIndex((item) => item.id === id)
                    onMoveTask(id, column.id, epic?.id || null, cellCards[index + (direction === 'up' ? -1 : 2)]?.id || null)
                  }} dragProps={{ ...getDragProps({ id: card.id, kind: 'task' }), onDragOver: (event) => dragOver(event, card.id, 'task'), onDrop: (event) => dropTask(event, column.id, epic?.id || null, card.id) }} />}</DevScope>)}
                  {!visibleCards.length && <div className="kanban__empty-column">{searching ? 'No matching tasks' : compact ? 'No tasks' : 'Drop a task here'}</div>}
                </div>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => onNewCard({ columnId: column.id, parentId: epic?.id || null })}>+ Add task</Button>
              </>}
            </td>
          })}
        </EpicRow>
      })}
      <tfoot><tr>{!compact && <th scope="row" className="kanban__epic-heading">Archived</th>}{columns.map((column) => {
        const archived = column.cardsByColumnId.nodes.filter((card) => card.archivedAt && matchesCard(card)).sort((a, b) => b.archivedAt.localeCompare(a.archivedAt))
        return <td key={column.id} className={`kanban__epic-cell ${statusClass(column.title)}${collapsed(column) ? ' kanban__epic-cell--collapsed' : ''}`}>
          {collapsed(column) ? <span className="kanban__cell-count">{archived.length || ''}</span> : archived.length > 0 && <Fold><FoldTrigger>Archived {archived.length}</FoldTrigger><FoldContent><ul className="kanban__archived-cards">{archived.map((card) => <DevScope key={card.id} id="ho9jawc" state={{ card: card.id }}><AttachmentDropCard as="li" cardId={card.id} busy={busy} className="kanban__archived-card"><div className="kanban__archived-details"><CardReference card={card} /><button className="kanban__archived-title" disabled={busy} onClick={() => onOpenCard(board.id, card)}>{card.title}</button><CardSessions card={card} /><CardRelationships card={card} hierarchy={hierarchy} busy={busy} onOpenCard={onOpenCard} /></div>{hierarchy.getCard(card.parentId)?.archivedAt
            ? <span>Restore epic first</span>
            : <Button variant="ghost" size="sm" disabled={busy} onClick={() => onArchive(card)} aria-label={`Restore ${card.title}`}>Restore</Button>}</AttachmentDropCard></DevScope>)}</ul></FoldContent></Fold>}
        </td>
      })}</tr></tfoot>
    </table>
    {!compact && addColumn}
  </div>
}

export default KanbanRows
