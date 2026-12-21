import {
  Background, BaseEdge, ConnectionMode, Controls, EdgeLabelRenderer, Handle, MarkerType,
  Position, ReactFlow, getSmoothStepPath, useReactFlow, useStoreApi,
} from '@xyflow/react'
import { Button } from 'component-library'
import { addShape, makeEdge, shapes } from './flow'

const Shape = ({ data }) => {
  return (
    <div className={`flow-shape flow-shape--${data.kind}`}>
      {data.kind === 'decision' && (
        <svg className="flow-shape__diamond" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polygon points="50,0 100,50 50,100 0,50" vectorEffect="non-scaling-stroke" />
        </svg>
      )}
      <span className="flow-shape__label" title={data.label}>{data.label || shapes[data.kind]}</span>
      {Object.values(Position).map(side => {
        return <Handle key={side} id={side} type="source" position={side} aria-label={`Connect from ${side}`} />
      })}
    </div>
  )
}

const Transition = ({ id, sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, markerEnd, label, selected }) => {
  const [path, x, y] = getSmoothStepPath({
    sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, borderRadius: 12,
  })
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} interactionWidth={24} />
      {label && (
        <EdgeLabelRenderer>
          <div className={`flow-link nodrag nopan${selected ? ' flow-link--selected' : ''}`}
            style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}>
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}

const nodeTypes = { shape: Shape }
const edgeTypes = { transition: Transition }
const edgeOptions = {
  type: 'transition',
  markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18, color: '#96aac4' },
}
const origin = [0.5, 0.5]
const fitOptions = { padding: 0.17, maxZoom: 1.1 }

export const ShapeTools = ({ history }) => {
  const canvas = useReactFlow()
  const store = useStoreApi()
  const { flow, change } = history
  const parent = flow.nodes.find(node => node.selected && node.data.kind !== 'end')
  const insert = kind => {
    const { x, y, zoom } = canvas.getViewport()
    const { width: screenWidth, height: screenHeight } = store.getState()
    const width = screenWidth / zoom
    const height = screenHeight / zoom
    const center = { x: width / 2 - x / zoom, y: height / 2 - y / zoom }
    const next = addShape(flow, kind, center)
    change(() => next)
    const position = next.nodes.at(-1).position
    if (Math.abs(position.x - center.x) + 120 > width / 2 || Math.abs(position.y - center.y) + 90 > height / 2) {
      canvas.setCenter(position.x, position.y, { zoom, duration: 220 })
    }
  }

  return (
    <section className="diagrams__section column">
      <h2>Add shape</h2>
      <div className="diagrams__palette">
        {Object.entries(shapes).map(([kind, label]) => (
          <Button key={kind} devId={`diagrams-add-${kind}`} variant="secondary" size="sm" onClick={() => insert(kind)}>
            <span className={`diagrams__symbol diagrams__symbol--${kind}`} aria-hidden="true" />{label}
          </Button>
        ))}
      </div>
      <p className="diagrams__hint">{parent ? 'The next step connects to the selected shape. Click the canvas to add it separately.' : 'Drag between dots to connect shapes. Select an arrow to label the branch.'}</p>
    </section>
  )
}

const FlowCanvas = ({ history, onEdit }) => {
  const { flow, change, onNodesChange, onEdgesChange } = history
  const connect = ({ source, target, sourceHandle, targetHandle }) => {
    if (source === target || flow.edges.some(edge => edge.source === source && edge.target === target
      && edge.sourceHandle === sourceHandle && edge.targetHandle === targetHandle)) return
    const edge = makeEdge(source, target, sourceHandle, targetHandle)
    change(current => ({
      nodes: current.nodes.map(node => ({ ...node, selected: false })),
      edges: [...current.edges.map(item => ({ ...item, selected: false })), { ...edge, selected: true }],
    }))
  }

  return (
    <div className="diagrams__canvas">
      <ReactFlow nodes={flow.nodes} edges={flow.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={connect}
        onNodeDoubleClick={onEdit} onEdgeDoubleClick={onEdit}
        nodeOrigin={origin} defaultEdgeOptions={edgeOptions} connectionMode={ConnectionMode.Loose}
        isValidConnection={connection => connection.source !== connection.target}
        fitView fitViewOptions={fitOptions} minZoom={0.1} maxZoom={2.5} colorMode="dark"
        deleteKeyCode={null} multiSelectionKeyCode={null} selectionKeyCode={null}
        zoomOnDoubleClick={false} edgesReconnectable={false}>
        <Background gap={20} size={1.2} color="var(--border)" />
        <Controls showInteractive={false} fitViewOptions={fitOptions} />
      </ReactFlow>
    </div>
  )
}

export default FlowCanvas
