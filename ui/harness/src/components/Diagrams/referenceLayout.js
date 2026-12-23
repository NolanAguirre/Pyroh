// Move whole rows and columns together. Anchor the first open box so its
// center stays put even when the graph grows above it or to its left.
const spread = (items, axis, size, gap, neighbors, anchor) => {
  const ordered = [...items].sort((a, b) => a[axis] - b[axis])
  const original = anchor[axis]
  let offset = 0
  ordered.forEach((item, index) => {
    item[axis] += offset
    for (let i = 0; i < index; i++) {
      const other = ordered[i]
      if (!neighbors(item, other)) continue
      const min = other[axis] + (other[size] + item[size]) / 2 + gap
      if (item[axis] < min) {
        offset += min - item[axis]
        item[axis] = min
      }
    }
  })
  const shift = anchor[axis] - original
  for (const item of items) item[axis] -= shift
}

const arrange = (items, rem) => {
  const anchor = items.find(item => item.child) || items[0]
  if (!anchor) return
  const gap = 4 * rem
  spread(items, 'x', 'width', gap, (a, b) => Math.abs(a.y - b.y) < gap, anchor)
  spread(items, 'y', 'height', gap, (a, b) => Math.abs(a.x - b.x) < (a.width + b.width) / 2 + gap, anchor)
}

const bounds = (items, rem) => {
  const left = Math.min(...items.map(item => item.x - item.width / 2))
  const right = Math.max(...items.map(item => item.x + item.width / 2))
  const top = Math.min(...items.map(item => item.y - item.height / 2))
  const bottom = Math.max(...items.map(item => item.y + item.height / 2))
  return {
    width: Math.max(28 * rem, right - left + 8 * rem),
    height: Math.max(18 * rem, bottom - top + 11 * rem),
    x: items.length ? -(left + right) / 2 : 0,
    y: items.length ? -(top + bottom) / 2 + 1.5 * rem : 0,
  }
}

export const referenceLayout = ({ flow, diagramId, diagrams, expanded, measurements, toggle, rem }) => {
  const titles = new Map(diagrams.map(item => [item.id, item.title]))
  const nodes = []
  const edges = []
  const visible = new Set()

  // Include the referencing node in the path so repeated links expand independently.
  const layout = (graph, prefix, ancestors) => {
    const items = graph.nodes.map(node => {
      const id = prefix + node.id
      const target = node.data.referencedDiagramId
      const path = id + '/' + target
      const cyclic = ancestors.includes(target)
      const entry = !cyclic && expanded.get(path)
      const measured = prefix ? measurements.get(id) : node.measured
      if (entry) visible.add(path)
      const child = entry?.flow && layout(entry.flow, path + '/', [...ancestors, target])
      const reference = target && {
        title: entry?.flow?.title || titles.get(target) || 'Linked diagram',
        cyclic,
        expanded: !!entry,
        message: entry?.error || (entry && !child ? 'Loading diagram…' : ''),
        toggle: () => toggle(id, target, path),
      }
      return {
        node, id, reference, child, measured,
        ...node.position,
        width: child?.width ?? measured?.width ?? 12.5 * rem,
        height: child?.height ?? measured?.height ?? 7.5 * rem,
      }
    })
    if (prefix || items.some(item => item.child)) arrange(items, rem)
    return { items, graph, prefix, ...bounds(items, rem) }
  }

  // Flatten into one React Flow viewport. Each level draws its edges above
  // its containing box, then draws its own nodes above those edges.
  const draw = ({ items, graph, prefix }, dx, dy, layer) => {
    for (const item of items) {
      const { node, id, reference, child, measured } = item
      const position = { x: item.x + dx, y: item.y + dy }
      const frame = child && { width: child.width / rem + 'rem', height: child.height / rem + 'rem' }
      nodes.push({
        ...node, id, position, measured, zIndex: layer + 1,
        data: { ...node.data, reference, frame, nested: !!prefix },
        ...(prefix && { selectable: false, draggable: false, connectable: false, focusable: false }),
      })
      if (child) draw(child, position.x + child.x, position.y + child.y, layer + 2)
    }
    for (const edge of graph.edges) {
      edges.push(prefix ? {
        ...edge, id: prefix + edge.id, source: prefix + edge.source, target: prefix + edge.target,
        selectable: false, focusable: false, zIndex: layer, data: { layer },
      } : edge)
    }
  }

  draw(layout(flow, '', diagramId ? [diagramId] : []), 0, 0, 0)
  return { nodes, edges, visible }
}
