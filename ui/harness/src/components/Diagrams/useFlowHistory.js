import { useState } from 'react'
import { applyEdgeChanges, applyNodeChanges } from '@xyflow/react'

const limit = 60

const useFlowHistory = initial => {
  const [history, setHistory] = useState(() => ({ past: [], flow: initial, future: [] }))
  const { past, flow, future } = history

  // Group a drag or a single field edit into one undo action.
  const change = (update, group, finish = false) => {
    setHistory(current => ({
      past: group && current.group === group
        ? current.past
        : [...current.past.slice(1 - limit), current.flow],
      flow: { ...current.flow, ...update(current.flow) },
      future: [],
      group: finish ? null : group,
    }))
  }
  const finishEdit = () => setHistory(current => ({ ...current, group: null }))

  const undo = () => {
    if (past.length) setHistory({ past: past.slice(0, -1), flow: past.at(-1), future: [flow, ...future] })
  }
  const redo = () => {
    if (future.length) setHistory({ past: [...past, flow], flow: future[0], future: future.slice(1) })
  }

  const onNodesChange = changes => {
    const update = current => ({ nodes: applyNodeChanges(changes, current.nodes) })
    const move = changes.find(item => item.type === 'position' && item.position)
    if (move) {
      change(update, 'move', !move.dragging)
      return
    }
    setHistory(current => ({ ...current, flow: { ...current.flow, ...update(current.flow) } }))
  }

  const onEdgesChange = changes => {
    setHistory(current => ({
      ...current, flow: { ...current.flow, edges: applyEdgeChanges(changes, current.flow.edges) },
    }))
  }

  return { flow, change, finishEdit, undo, redo, canUndo: !!past.length, canRedo: !!future.length, onNodesChange, onEdgesChange }
}

export default useFlowHistory
