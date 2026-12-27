import { useEffect, useMemo, useRef } from 'react'
import { ReactFlowProvider } from '@xyflow/react'
import { Button, DevScope } from 'component-library'
import { Icon, ICONS } from '../components/Sidebar/icons'
import FlowCanvas, { ShapeTools } from '../components/Diagrams/FlowCanvas'
import Inspector from '../components/Diagrams/Inspector'
import useDiagrams from '../components/Diagrams/useDiagrams'
import useFlowHistory from '../components/Diagrams/useFlowHistory'
import { fromDiagram, removeSelection, toDiagram } from '../components/Diagrams/flow'
import '@xyflow/react/dist/style.css'
import './DiagramsView.css'

const confirmDiscard = () => window.confirm('Discard unsaved changes to this diagram?')

const PageTitle = ({ workspace, onBack }) => {
  return (
    <div className="diagrams__heading row">
      <Button devId="o2zphnb" size="sm" variant="secondary" onClick={onBack}>Back</Button>
      <Icon d={ICONS.diagrams} />
      <h1>Diagrams</h1>
      <span className="diagrams__workspace">{workspace.name}</span>
    </div>
  )
}

const DiagramEditor = ({ workspace, modes, onBack, navigationGuard, library }) => {
  const { file, list, busy, error, conflict, save, open, create, example, remove } = library
  const { saved } = file
  const history = useFlowHistory(file.initial)
  const { flow, change, finishEdit, undo, redo, canUndo, canRedo } = history
  const labelRef = useRef(null)
  const node = flow.nodes.find(item => item.selected)
  const edge = flow.edges.find(item => item.selected)
  const data = useMemo(() => toDiagram(flow), [flow])
  const baseline = useMemo(() => JSON.stringify(toDiagram(saved ? fromDiagram(saved) : file.initial)), [file])
  const dirty = JSON.stringify(data) !== baseline
  const invalid = !data.title.trim() || data.nodes.some(item => !item.label.trim())
  const canSave = !busy && !invalid && (!saved || dirty)
  const status = busy ? `${busy}…` : dirty ? 'Unsaved changes' : saved ? 'Saved' : file.example ? 'Example' : 'New diagram'

  useEffect(() => {
    if (!dirty && !busy) return
    const warn = event => {
      event.preventDefault()
      event.returnValue = ''
    }
    navigationGuard.current = () => !busy && confirmDiscard()
    window.addEventListener('beforeunload', warn)
    return () => {
      navigationGuard.current = null
      window.removeEventListener('beforeunload', warn)
    }
  }, [navigationGuard, dirty, busy])

  const switchTo = action => {
    if (!busy && (!dirty || confirmDiscard())) action()
  }
  const removeSelected = () => {
    if (node || edge) change(removeSelection)
  }
  const saveChanges = (copy = false) => {
    if (invalid || busy) return
    finishEdit()
    save(data, copy)
  }
  const setField = (field, value) => change(() => ({ [field]: value }), field === 'title' ? field : null)
  const onKeyDown = event => {
    if (busy || event.defaultPrevented || event.nativeEvent.isComposing) return
    const modifier = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    if (modifier && key === 's') {
      event.preventDefault()
      if (canSave && !conflict) saveChanges()
      return
    }
    if (event.target.closest('input, textarea, select, [contenteditable]')) return
    if (modifier && (key === 'z' || key === 'y')) {
      event.preventDefault()
      if (key === 'y' || event.shiftKey) redo()
      else undo()
    } else if ((node || edge) && (key === 'delete' || key === 'backspace')) {
      event.preventDefault()
      removeSelected()
    }
  }

  return (
    <div className="diagrams" onKeyDown={onKeyDown}>
      <DevScope id="hvb8dbw">
        <header className="diagrams__topbar row">
          <PageTitle workspace={workspace} onBack={onBack} />
          <DevScope id="8dmby9b">
            <div className="diagrams__files row">
              <DevScope id="tyudl1k" state={{ diagram: saved?.id }}>
                <select aria-label="Open saved diagram" value={saved?.id || ''} disabled={!!busy || !list.length}
                  onChange={event => switchTo(() => open(event.target.value))}>
                  <option value="" disabled>{list.length ? 'Open diagram…' : 'No saved diagrams'}</option>
                  {list.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
                </select>
              </DevScope>
              <Button devId="wyfrbl7" size="sm" variant="secondary" disabled={!!busy} onClick={() => switchTo(create)}>+ New</Button>
            </div>
          </DevScope>
          <DevScope id="g0mxsg8" state={{ busy, dirty, canSave }}>
            <div className="diagrams__actions row">
              <span className="diagrams__status" role="status">{status}</span>
              <Button devId="9jgovj5" size="sm" disabled={!canSave || conflict}
                title="Save diagram (Ctrl or Command + S)" onClick={() => saveChanges()}>Save</Button>
            </div>
          </DevScope>
        </header>
      </DevScope>
      {(error || invalid) && (
        <DevScope id="61vfh10" state={{ conflict: !!conflict, invalid }}>
          <div className="diagrams__alert row" role="alert">
            {error || (!data.title.trim() ? 'Enter a title before saving.' : 'Give every shape a label before saving.')}
            {conflict && (
              <>
                <Button devId="0pderc0" size="sm" disabled={!!busy || invalid} onClick={() => saveChanges(true)}>Save a copy</Button>
                {saved && <Button devId="sribpxo" variant="secondary" size="sm" disabled={!!busy} onClick={() => switchTo(() => open(saved.id))}>Reload</Button>}
              </>
            )}
          </div>
        </DevScope>
      )}
      <main className="diagrams__body" inert={!!busy}>
        <DevScope id="utdybci">
          <aside className="diagrams__tools" aria-label="Diagram tools">
            <DevScope id="gv5kpa4">
              <section className="diagrams__section column">
                <DevScope id="nk2y4tc">
                  <label className="column">
                    Diagram title
                    <input maxLength={120} value={flow.title} aria-invalid={!flow.title.trim()}
                      onChange={event => setField('title', event.target.value)} onBlur={finishEdit}
                      onFocus={event => event.target.select()} />
                  </label>
                </DevScope>
                <DevScope id="6wqzw4c" state={{ mode: flow.modeId }}>
                  <label className="column">
                    Mode
                    <select value={flow.modeId} onChange={event => setField('modeId', event.target.value)}>
                      <option value="">No linked mode</option>
                      {flow.modeId && !modes.some(mode => mode.id === flow.modeId) && <option value={flow.modeId}>{flow.modeId} (unavailable)</option>}
                      {modes.map(mode => <option key={mode.id} value={mode.id}>{mode.label || mode.id}</option>)}
                    </select>
                  </label>
                </DevScope>
              </section>
            </DevScope>
            <ShapeTools devId="qi7d6wv" history={history} />
            <Inspector devId="pkvpimn" history={history} node={node} edge={edge} onRemove={removeSelected} labelRef={labelRef}
              diagrams={list} diagramId={saved?.id} />
            <div className="diagrams__footer">
              {saved ? (
                <Button devId="91gzjhg" variant="ghost" size="sm" addClassName="diagrams__remove" onClick={remove}>Delete diagram</Button>
              ) : (
                <Button devId="8ul2py6" variant="ghost" size="sm" onClick={() => switchTo(file.example ? create : example)}>
                  {file.example ? 'Start from scratch' : 'Load example'}
                </Button>
              )}
            </div>
          </aside>
        </DevScope>
        <div className="diagrams__drawing">
          <DevScope id="nkvtui0" state={{ canUndo, canRedo }}>
            <div className="diagrams__history row">
              <Button devId="u45y8ra" size="sm" variant="secondary" disabled={!canUndo} onClick={undo}>Undo</Button>
              <Button devId="b6dhy5v" size="sm" variant="secondary" disabled={!canRedo} onClick={redo}>Redo</Button>
            </div>
          </DevScope>
          <FlowCanvas devId="3yfpdr9" history={history} diagrams={list} diagramId={saved?.id} onEdit={() => labelRef.current?.select()} />
        </div>
      </main>
    </div>
  )
}

const DiagramsView = props => {
  const library = useDiagrams()
  return (
    <DevScope id="abmu5up" state={{ workspace: props.workspace.id, diagram: library.file?.saved?.id }}>
      {library.file ? (
        <ReactFlowProvider key={library.file.key}>
          <DiagramEditor {...props} library={library} />
        </ReactFlowProvider>
      ) : (
        <div className="diagrams">
          <header className="diagrams__topbar row"><PageTitle {...props} /></header>
          <DevScope id="rb0bu29" state={{ loading: !!library.busy }}>
            <div className="diagrams__alert row" role="status">
              {library.busy ? 'Loading diagrams…' : library.error}
              {!library.busy && <Button devId="vgxkl10" size="sm" onClick={library.retry}>Retry</Button>}
            </div>
          </DevScope>
        </div>
      )}
    </DevScope>
  )
}

export default DiagramsView
