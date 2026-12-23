import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useReactFlow, useStoreApi } from '@xyflow/react'
import { useWorkspaceApi, useWorkspaceId } from '../../common/workspaceApi'
import { fromDiagram } from './flow'
import { referenceLayout } from './referenceLayout'

const useDiagramReferences = ({ history, diagramId, diagrams }) => {
  const { flow, onNodesChange } = history
  const api = useWorkspaceApi()
  const workspaceId = useWorkspaceId()
  const canvas = useReactFlow()
  const store = useStoreApi()
  const [expanded, setExpanded] = useState(new Map())
  const [measurements, setMeasurements] = useState(new Map())
  const requests = useRef(new Map())
  const focus = useRef(null)

  useEffect(() => {
    const pending = requests.current
    return () => {
      for (const controller of pending.values()) controller.abort()
      pending.clear()
    }
  }, [workspaceId])

  const toggle = useCallback(async (id, target, path) => {
    if (expanded.has(path)) {
      focus.current = { id, zoom: expanded.get(path).zoom }
      setExpanded(current => {
        const next = new Map(current)
        next.delete(path)
        return next
      })
      return
    }

    const controller = new AbortController()
    const { signal } = controller
    requests.current.set(path, controller)
    const zoom = canvas.getZoom()
    setExpanded(current => new Map(current).set(path, { zoom }))
    let result
    try {
      const { diagram } = await api.getDiagram(workspaceId, target, signal)
      result = { flow: fromDiagram(diagram) }
    } catch (error) {
      result = { error: error.status === 404 ? 'Diagram unavailable' : 'Could not load diagram' }
    }
    if (signal.aborted) return
    requests.current.delete(path)
    if (result.flow) focus.current = { id }
    setExpanded(current => current.has(path) ? new Map(current).set(path, { zoom, ...result }) : current)
  }, [api, canvas, expanded, workspaceId])

  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
  const view = useMemo(() => referenceLayout({ flow, diagramId, diagrams, expanded, measurements, toggle, rem }),
    [flow, diagramId, diagrams, expanded, measurements, toggle, rem])
  const hasFrames = view.nodes.some(node => node.data.frame)

  // Relinking, undo, deletion and collapsing a parent retire its entire subtree.
  useEffect(() => {
    for (const [path, controller] of requests.current) {
      if (view.visible.has(path)) continue
      controller.abort()
      requests.current.delete(path)
    }
    if (view.visible.size !== expanded.size) {
      setExpanded(current => new Map([...current].filter(([path]) => view.visible.has(path))))
    }
    if (measurements.size && measurements.size > view.nodes.length - flow.nodes.length) {
      const ids = new Set(view.nodes.map(node => node.id))
      setMeasurements(current => new Map([...current].filter(([id]) => ids.has(id))))
    }
  }, [view, expanded, measurements, flow.nodes])

  useEffect(() => {
    if (!focus.current) return
    const { id, zoom } = focus.current
    focus.current = null
    const node = view.nodes.find(item => item.id === id)
    if (!node) return
    const { width, height } = store.getState()
    const { position, data: { frame } } = node
    const fit = frame && Math.min(1, width / (frame.width + 8 * rem), height / (frame.height + 8 * rem))
    canvas.setCenter(position.x, position.y, { zoom: zoom ?? fit ?? canvas.getZoom(), duration: 220 })
  }, [view, canvas, store, rem])

  const changeNodes = changes => {
    const root = changes.filter(change => !change.id?.includes('/') && !(hasFrames && change.type === 'position'))
    const sizes = changes.filter(change => change.id?.includes('/') && change.dimensions)
    if (sizes.length) {
      setMeasurements(current => {
        const next = new Map(current)
        for (const change of sizes) next.set(change.id, change.dimensions)
        return next
      })
    }
    if (root.length) onNodesChange(root)
  }

  return {
    nodes: view.nodes, edges: view.edges, changeNodes,
    hasFrames,
    collapseAll: () => {
      setExpanded(new Map())
      canvas.fitView({ nodes: flow.nodes, padding: 0.17, maxZoom: 1.1, duration: 220 })
    },
  }
}

export default useDiagramReferences
