const { invalid } = require('../registry/mcpValidation')

// The UI positions shapes by their centers. Leave room for decision diamonds,
// branch labels and the smooth-step connectors between rows.
const columnWidth = 300
const rowHeight = 180

const chooseHandles = (source, target) => {
  const dx = target.x - source.x
  const dy = target.y - source.y
  if (dy < 0 && dx === 0) return { sourceHandle: 'right', targetHandle: 'right' }
  if (dx !== 0 && (dy <= 0 || source.kind === 'decision' || Math.abs(dx) > Math.abs(dy))) {
    return { sourceHandle: dx > 0 ? 'right' : 'left', targetHandle: dy > 0 ? 'top' : dx > 0 ? 'left' : 'right' }
  }
  return { sourceHandle: 'bottom', targetHandle: 'top' }
}

const placeNode = nodes => ({
  x: nodes.at(-1)?.x ?? 0,
  y: nodes.reduce((bottom, node) => Math.max(bottom, node.y), -rowHeight) + rowHeight,
})

const checkConnections = edges => {
  const seen = new Set()
  for (const { source, target, sourceHandle, targetHandle } of edges) {
    if (source === target) throw invalid('Connect two different nodes. The canvas does not allow self-loops.')
    const key = JSON.stringify([source, target, sourceHandle, targetHandle])
    if (seen.has(key)) throw invalid('Duplicate connection. Edit the existing branch or choose different handles.')
    seen.add(key)
  }
}

// Ignore back edges only for ranking. A merge belongs below its deepest parent.
// Use an explicit stack so a long chain does not exhaust the call stack.
const ranksFor = (nodes, edges) => {
  const outgoing = new Map(nodes.map(node => [node.id, []]))
  const targets = new Set()
  for (const { source, target } of edges) {
    outgoing.get(source).push(target)
    targets.add(target)
  }
  const ranks = new Map()
  const active = new Set()
  const order = []
  const roots = nodes.filter(node => node.kind === 'start' || !targets.has(node.id))
  for (const { id } of [...roots, ...nodes]) {
    if (ranks.has(id)) continue
    ranks.set(id, 0)
    active.add(id)
    const stack = [{ id, index: 0 }]
    while (stack.length) {
      const frame = stack.at(-1)
      const children = outgoing.get(frame.id)
      if (frame.index === children.length) {
        order.push(frame.id)
        active.delete(frame.id)
        stack.pop()
        continue
      }
      const child = children[frame.index]
      if (active.has(child)) {
        children[frame.index] = null
      } else if (!ranks.has(child)) {
        ranks.set(child, 0)
        active.add(child)
        stack.push({ id: child, index: 0 })
      }
      frame.index += 1
    }
  }
  for (const id of order.reverse()) {
    for (const child of outgoing.get(id)) {
      if (child !== null) ranks.set(child, Math.max(ranks.get(child), ranks.get(id) + 1))
    }
  }
  return ranks
}

const arrange = (nodes, edges, { preservePositions = false } = {}) => {
  const ranks = ranksFor(nodes, edges)
  const rows = new Map()
  const blocked = new Map()
  for (const node of nodes) {
    if (preservePositions && node.x !== undefined) {
      // Reserve nearby grid slots for caller-positioned nodes.
      const row = Math.round(node.y / rowHeight)
      for (const index of [row - 1, row, row + 1]) {
        if (Math.abs(node.y - index * rowHeight) >= 150) continue
        if (!blocked.has(index)) blocked.set(index, [])
        blocked.get(index).push(node.x)
      }
      continue
    }
    const rank = ranks.get(node.id)
    if (!rows.has(rank)) rows.set(rank, [])
    rows.get(rank).push(node)
  }
  for (const [rank, row] of rows) {
    const reserved = (blocked.get(rank) || []).sort((a, b) => a - b)
    let next = 0
    let x = -(row.length - 1) * columnWidth / 2
    for (const node of row) {
      while (next < reserved.length && reserved[next] < x + 220) {
        if (reserved[next] > x - 220) x += columnWidth
        if (reserved[next] <= x - 220) next += 1
      }
      node.x = x
      node.y = rank * rowHeight
      x += columnWidth
    }
  }
  const byId = new Map(nodes.map(node => [node.id, node]))
  const connections = edges.map(edge => ({
    ...chooseHandles(byId.get(edge.source), byId.get(edge.target)),
    ...edge,
  }))
  checkConnections(connections)
  return { nodes, edges: connections }
}

module.exports = { arrange, placeNode, chooseHandles, checkConnections }
