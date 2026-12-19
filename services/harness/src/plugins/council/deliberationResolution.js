// A prerequisite is directional. A conflict or a link between related ideas
// applies to the pair even if a member recorded it in only one direction.
const resolve = (proposals, votes) => {
  const graph = new Map(proposals.map(({ id }) => [id, {
    dependencies: new Set(), conflicts: new Set(), related: new Set(), decisions: new Set(),
  }]))
  for (const vote of votes) {
    const node = graph.get(vote.proposalId)
    node.decisions.add(vote.decision)
    for (const id of vote.dependsOn) node.dependencies.add(id)
    for (const id of vote.conflictsWith) {
      node.conflicts.add(id)
      graph.get(id).conflicts.add(vote.proposalId)
    }
    for (const id of [...vote.compatibleWith, ...vote.dependsOn]) {
      node.related.add(id)
      graph.get(id).related.add(vote.proposalId)
    }
  }

  const closure = id => {
    const required = new Set([id])
    for (const current of required) {
      for (const dependency of graph.get(current).dependencies) required.add(dependency)
    }
    return required
  }
  const conflict = ids => {
    for (const id of ids) {
      for (const other of graph.get(id).conflicts) {
        if (ids.has(other)) return [id, other]
      }
    }
  }
  const unanimous = (id, decision) => {
    const { decisions } = graph.get(id)
    return decisions.size === 1 && decisions.has(decision)
  }
  const eligible = new Map()
  const resolutions = proposals.map(({ id }) => {
    const decision = (outcome, reason) => ({ proposalId: id, outcome, reason, included: false })
    if (unanimous(id, 'deny')) return decision('deny', 'All members denied this proposal')
    if (!unanimous(id, 'approve')) return decision('defer', 'Approval was not unanimous')
    const required = closure(id)
    const missing = [...required].find(other => !unanimous(other, 'approve'))
    if (missing) return decision('defer', `Dependency ${missing} lacks unanimous approval`)
    const pair = conflict(required)
    if (pair) return decision('defer', `Required proposals conflict (${pair.join(', ')})`)
    eligible.set(id, required)
    return decision('approve', 'All members approved this proposal and its dependencies')
  })

  const options = [...eligible].map(([proposalId, required]) => {
    const { conflicts, related } = graph.get(proposalId)
    return {
      proposalId,
      dependsOn: [...required].filter(id => id !== proposalId),
      conflictsWith: [...conflicts].filter(id => eligible.has(id)),
      compatibleWith: [...related].filter(id => eligible.has(id) && !conflicts.has(id)),
    }
  })
  const select = ids => {
    const selected = new Set(ids)
    const pair = conflict(selected)
    if (pair) throw new Error(`Selected proposals conflict (${pair.join(', ')})`)
    const connected = new Set([ids[0]])
    for (const id of connected) {
      for (const dependency of eligible.get(id)) {
        if (!selected.has(dependency)) throw new Error(`Include dependency ${dependency} of ${id}`)
      }
      for (const other of graph.get(id).related) {
        if (selected.has(other)) connected.add(other)
        else if (eligible.has(other) && !conflict(new Set([...selected, ...eligible.get(other)]))) {
          throw new Error(`Include related eligible proposal ${other} and its dependencies`)
        }
      }
    }
    if (connected.size !== selected.size) throw new Error('Select only one connected group of related proposals')
  }
  return { resolutions, options, select }
}

module.exports = resolve
