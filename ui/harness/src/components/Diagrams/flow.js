import { randomUUID } from 'component-library'

export const shapes = {
  start: 'Start',
  step: 'Step',
  decision: 'Decision',
  end: 'End',
}

export const makeNode = (kind, position, label = shapes[kind]) => ({
  id: randomUUID(),
  type: 'shape',
  position,
  data: { kind, label },
})

export const makeEdge = (source, target, sourceHandle = 'bottom', targetHandle = 'top', label = '') => ({
  id: randomUUID(), source, target, sourceHandle, targetHandle, label,
})

export const blankFlow = () => ({
  title: 'Untitled diagram',
  modeId: '',
  nodes: [{ ...makeNode('start', { x: 0, y: 0 }), selected: true }],
  edges: [],
})

export const exampleFlow = () => {
  const start = makeNode('start', { x: 0, y: 0 })
  const plan = makeNode('step', { x: 0, y: 120 }, 'Draft a plan')
  const decision = makeNode('decision', { x: 0, y: 280 }, 'Approved?')
  const revise = makeNode('step', { x: 300, y: 280 }, 'Revise plan')
  const execute = makeNode('step', { x: 0, y: 440 }, 'Execute steps')
  const end = makeNode('end', { x: 0, y: 560 })

  return {
    title: 'Plan review',
    modeId: '',
    nodes: [start, plan, decision, revise, execute, end],
    edges: [
      makeEdge(start.id, plan.id),
      makeEdge(plan.id, decision.id),
      makeEdge(decision.id, revise.id, 'right', 'left', 'No'),
      makeEdge(revise.id, plan.id, 'top', 'right'),
      makeEdge(decision.id, execute.id, 'bottom', 'top', 'Yes'),
      makeEdge(execute.id, end.id),
    ],
  }
}

export const fromDiagram = ({ title, modeId, nodes, edges }) => ({
  title, modeId, edges,
  nodes: nodes.map(({ id, kind, label, x, y, referencedDiagramId }) => ({
    id, type: 'shape', data: { kind, label, referencedDiagramId }, position: { x, y },
  })),
})

// Measurements, focus and selection belong to the canvas only.
export const toDiagram = ({ title, modeId, nodes, edges }) => ({
  title: title.trim(), modeId,
  nodes: nodes.map(({ id, data: { kind, label, referencedDiagramId }, position: { x, y } }) => ({
    id, kind, label: label.trim(), x, y, ...(referencedDiagramId && { referencedDiagramId }),
  })),
  edges: edges.map(({ id, source, target, sourceHandle, targetHandle, label }) => ({
    id, source, target, sourceHandle, targetHandle, label: label.trim(),
  })),
})

export const addShape = (flow, kind, center) => {
  const parent = flow.nodes.find(node => node.selected && node.data.kind !== 'end' && kind !== 'start')
  const branch = parent && flow.edges.some(edge => edge.source === parent.id)
  const position = parent
    ? { x: parent.position.x + (branch ? 300 : 0), y: parent.position.y + (branch ? 0 : 180) }
    : { x: Math.round(center.x), y: Math.round(center.y) }
  while (flow.nodes.some(node =>
    Math.abs(node.position.x - position.x) < 220 && Math.abs(node.position.y - position.y) < 150)) {
    position.y += 180
  }
  const node = makeNode(kind, position)
  const edges = flow.edges.map(edge => ({ ...edge, selected: false }))
  if (parent) {
    edges.push(branch ? makeEdge(parent.id, node.id, 'right', 'left') : makeEdge(parent.id, node.id))
  }
  return {
    nodes: [...flow.nodes.map(item => ({ ...item, selected: false })), { ...node, selected: true }],
    edges,
  }
}

export const removeSelection = ({ nodes, edges }) => {
  const removed = new Set(nodes.filter(node => node.selected).map(node => node.id))
  return {
    nodes: nodes.filter(node => !node.selected),
    edges: edges.filter(edge => !edge.selected && !removed.has(edge.source) && !removed.has(edge.target)),
  }
}
