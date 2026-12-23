import { Button } from 'component-library'
import { shapes } from './flow'

const Inspector = ({ history, node, edge, onRemove, labelRef, diagrams, diagramId }) => {
  const { flow, change, finishEdit } = history
  const item = node || edge
  if (!item) {
    return (
      <section className="diagrams__section column">
        <h2>Selection</h2>
        <p className="diagrams__hint">Select a shape or arrow to edit it. Drag the canvas to pan and scroll to zoom.</p>
      </section>
    )
  }

  const updateNode = (values, field) => change(current => ({
    nodes: current.nodes.map(entry => entry.id === node.id
      ? { ...entry, data: { ...entry.data, ...values } }
      : entry),
  }), field)
  const setLabel = label => {
    if (node) return updateNode({ label }, node.id)
    change(current => ({
      edges: current.edges.map(entry => entry.id === edge.id ? { ...entry, label } : entry),
    }), edge.id)
  }
  const name = id => flow.nodes.find(entry => entry.id === id)?.data.label
  const label = node ? node.data.label : edge.label
  const reference = node?.data.referencedDiagramId

  return (
    <section className="diagrams__section column" key={item.id}>
      <div className="row diagrams__spread">
        <h2>{node ? 'Shape' : 'Arrow'}</h2>
        <Button devId="diagrams-remove" size="sm" variant="ghost" addClassName="diagrams__remove" onClick={onRemove}>Remove</Button>
      </div>
      {node ? (
        <select aria-label="Shape type" value={node.data.kind} onChange={event => updateNode({ kind: event.target.value })}>
          {Object.entries(shapes).map(([kind, text]) => <option key={kind} value={kind}>{text}</option>)}
        </select>
      ) : (
        <p className="diagrams__hint">{name(edge.source)} → {name(edge.target)}</p>
      )}
      <label className="column">
        {node ? 'Label' : 'Branch label'}
        <textarea ref={labelRef} value={label} maxLength={node ? 240 : 120} rows={2}
          aria-invalid={!!node && !label.trim()} placeholder={node ? 'Describe this step' : 'Yes, No, or a condition'}
          onChange={event => setLabel(event.target.value)} onBlur={finishEdit} />
      </label>
      {node && !label.trim() && <p className="diagrams__error">Enter a label before saving.</p>}
      {node && (
        <label className="column">
          Linked diagram
          <select value={reference || ''} onChange={event => updateNode({ referencedDiagramId: event.target.value || undefined })}>
            <option value="">No linked diagram</option>
            {reference && !diagrams.some(item => item.id === reference) && (
              <option value={reference} disabled>Unavailable ({reference})</option>
            )}
            {diagrams.map(item => (
              <option key={item.id} value={item.id} disabled={item.id === diagramId}>
                {item.title}{item.id === diagramId ? ' (current)' : ''}
              </option>
            ))}
          </select>
        </label>
      )}
    </section>
  )
}

export default Inspector
