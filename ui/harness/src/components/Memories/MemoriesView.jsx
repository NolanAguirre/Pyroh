import { useEffect, useState } from 'react'
import {
  Button,
  Card,
  CardHeader,
  CardSection,
  DevScope,
  FormSearch,
} from 'component-library'
import { useWorkspaceApi } from '../../common/workspaceApi'
import MemoryForm from './MemoryForm'
import MemoryProcess from './MemoryProcess'
import './Memories.css'

const formatDate = (ms) => (ms ? new Date(ms).toLocaleString() : '—')

const matches = (memory, query) => {
  if (!query) return true
  const needle = query.toLowerCase()
  return [memory.title, memory.content, memory.evidence, memory.sourceSessionId]
    .some((value) => typeof value === 'string' && value.toLowerCase().includes(needle))
}

const useMemories = () => {
  const api = useWorkspaceApi()
  const [refreshToken, setRefreshToken] = useState(0)
  const [state, setState] = useState({ memories: [], error: null, loading: true })

  useEffect(() => {
    const controller = new AbortController()
    setState((prev) => ({ ...prev, loading: true, error: null }))
    api
      .listMemories({}, { signal: controller.signal })
      .then((data) => setState({ memories: data.memories || [], error: null, loading: false }))
      .catch((err) => {
        if (err.name === 'AbortError') return
        setState((prev) => ({ ...prev, error: err.message, loading: false }))
      })
    return () => controller.abort()
  }, [refreshToken])

  const add = (memory) => setState((prev) => ({
    ...prev,
    memories: [memory, ...prev.memories.filter((item) => item.id !== memory.id)],
  }))
  const replace = (memory) => setState((prev) => ({
    ...prev,
    memories: prev.memories.map((item) => (item.id === memory.id ? memory : item)),
  }))
  const remove = (id) => setState((prev) => ({
    ...prev,
    memories: prev.memories.filter((item) => item.id !== id),
  }))

  return { ...state, add, replace, remove, refresh: () => setRefreshToken((n) => n + 1) }
}

const SessionLink = ({ sessionId, onOpenSession, onError }) => {
  const api = useWorkspaceApi()
  if (!sessionId || sessionId === 'manual') return <span>Manual</span>
  if (!onOpenSession) return <code>{sessionId}</code>

  return (
    <button
      type="button"
      className="memories__session"
      title={`Open session ${sessionId}`}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={async (event) => {
        event.stopPropagation()
        try {
          await onOpenSession(api.tag(sessionId))
        } catch (err) {
          onError(err.message)
        }
      }}
    >
      <code>{sessionId}</code>
    </button>
  )
}

const MemoryDetail = ({ memory, onSaved, onDeleted, onOpenSession, onSavingChange, onProcessSource }) => {
  const api = useWorkspaceApi()
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const run = async (fn) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const save = async (draft) => {
    const updated = await api.updateMemory(memory.id, draft)
    onSaved(updated)
    setEditing(false)
  }

  const remove = () => {
    if (!window.confirm(`Delete memory "${memory.title}"?`)) return
    run(async () => {
      await api.deleteMemory(memory.id)
      onDeleted(memory.id)
    })
  }

  if (editing) {
    return (
      <MemoryForm
        memory={memory}
        onSave={save}
        onCancel={() => setEditing(false)}
        onSavingChange={onSavingChange}
      />
    )
  }

  return (
    <DevScope id="m2k9w6d" state={{ id: memory.id, editing, busy }}>
      <Card>
        <CardHeader>
          <div className="memories__detail-head">
            <span className="memories__detail-title">{memory.title}</span>
            <div className="memories__actions">
              {memory.sourceSessionId && memory.sourceSessionId !== 'manual' && (
                <Button devId="m5b1q8d" variant="secondary" size="sm" onClick={() => onProcessSource(memory.sourceSessionId)} disabled={busy}>
                  Process source
                </Button>
              )}
              <Button devId="m6h2s9b" variant="secondary" size="sm" onClick={() => {
                setError(null)
                setEditing(true)
              }} disabled={busy}>
                Edit
              </Button>
              <Button devId="m1p5x8k" variant="danger" size="sm" onClick={remove} disabled={busy}>
                Delete
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardSection>
          <dl className="memories__meta">
            <dt>Source session</dt>
            <dd><SessionLink sessionId={memory.sourceSessionId} onOpenSession={onOpenSession} onError={setError} /></dd>
            <dt>Memory session</dt>
            <dd>{!memory.memorySessionId || memory.memorySessionId === 'manual' ? 'Manual' : <code>{memory.memorySessionId}</code>}</dd>
            <dt>Created</dt>
            <dd>{formatDate(memory.createdAt)}</dd>
            {memory.updatedAt && (
              <>
                <dt>Updated</dt>
                <dd>{formatDate(memory.updatedAt)}</dd>
              </>
            )}
          </dl>
          {error && <p className="memories__error">{error}</p>}
        </CardSection>
        <CardSection>
          <h4 className="memories__label">Content</h4>
          <p className="memories__text">{memory.content}</p>
        </CardSection>
        <CardSection>
          <h4 className="memories__label">Evidence</h4>
          {memory.evidence
            ? <p className="memories__text">{memory.evidence}</p>
            : <p className="hint">No evidence.</p>}
        </CardSection>
      </Card>
    </DevScope>
  )
}

const MemoriesView = ({ devId, onBack, onOpenSession }) => {
  const api = useWorkspaceApi()
  const { memories, error, loading, refresh, add, replace, remove } = useMemories()
  const [creating, setCreating] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [processSeed, setProcessSeed] = useState('')
  const [processBusy, setProcessBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState(null)
  const [linkError, setLinkError] = useState(null)

  const create = async (draft) => {
    const memory = await api.createMemory(draft)
    add(memory)
    setQuery('')
    setSelectedId(memory.id)
    setCreating(false)
  }

  const select = (id) => {
    if (saving || processBusy) return
    setCreating(false)
    setProcessing(false)
    setSelectedId(id)
  }

  const openProcess = (sessionId = '') => {
    if (saving || processBusy) return
    setCreating(false)
    setSelectedId(null)
    setProcessSeed(sessionId && sessionId !== 'manual' ? sessionId : '')
    setProcessing(true)
  }

  const visible = memories.filter((memory) => matches(memory, query))
  const selected = memories.find((memory) => memory.id === selectedId) || null

  return (
    <DevScope id={devId} state={{ count: memories.length, visible: visible.length, selected: selectedId, loading }}>
      <div className="memories">
        <header className="memories__topbar">
          <Button devId="m3d9z4f" variant="secondary" size="sm" onClick={onBack} disabled={saving}>
            ← Sessions
          </Button>
          <strong className="memories__title">Memories</strong>
          <div className="memories__filters">
            <FormSearch
              field={{ value: query, onChange: (e) => setQuery(e.target.value) }}
              placeholder="Search memories…"
            />
            <Button devId="m7a2n4c" variant="primary" size="sm" onClick={() => {
              if (processBusy) return
              setProcessing(false)
              setCreating(true)
            }} disabled={loading || creating || saving || processBusy}>
              Add memory
            </Button>
            <Button devId="m4k8p2s" variant="secondary" size="sm" onClick={() => openProcess('')} disabled={loading || processing || saving || processBusy}>
              Process transcripts
            </Button>
            <Button devId="m9f6b2w" variant="secondary" size="sm" onClick={refresh} disabled={loading || creating || saving}>
              {loading ? 'Loading…' : 'Refresh'}
            </Button>
          </div>
        </header>

        <main className="memories__body">
          <DevScope id="m0q4j7r" state={{ count: visible.length }}>
            <ul className="memories__list" aria-label="Memories">
              {error && <li className="memories__error">{error}</li>}
              {linkError && <li className="memories__error">{linkError}</li>}
              {!error && !loading && !visible.length && (
                <li className="hint">{memories.length ? 'No memories match.' : 'No memories yet.'}</li>
              )}
              {visible.map((memory) => (
                <li key={memory.id}>
                  <div
                    role="button"
                    tabIndex={saving || processBusy ? -1 : 0}
                    aria-disabled={saving || processBusy}
                    className={`memories__item${!creating && memory.id === selectedId ? ' memories__item--selected' : ''}`}
                    aria-pressed={!creating && memory.id === selectedId}
                    onClick={() => select(memory.id)}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' && event.key !== ' ') return
                      event.preventDefault()
                      select(memory.id)
                    }}
                  >
                    <span className="memories__item-title">{memory.title}</span>
                    <span className="memories__item-meta">
                      <span>{formatDate(memory.createdAt)}</span>
                      <SessionLink sessionId={memory.sourceSessionId} onOpenSession={saving || processBusy ? null : onOpenSession} onError={setLinkError} />
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </DevScope>
          <section className="memories__detail">
            {processing ? (
              <MemoryProcess
                key={processSeed || 'new'}
                seed={processSeed}
                onOpenSession={onOpenSession}
                onBusyChange={setProcessBusy}
              />
            ) : creating ? (
              <MemoryForm onSave={create} onCancel={() => setCreating(false)} onSavingChange={setSaving} />
            ) : selected
              ? (
                <MemoryDetail
                  key={selected.id}
                  memory={selected}
                  onSavingChange={setSaving}
                  onSaved={replace}
                  onDeleted={(id) => {
                    remove(id)
                    setSelectedId(null)
                  }}
                  onOpenSession={onOpenSession}
                  onProcessSource={openProcess}
                />
              )
              : <p className="hint">Select a memory, or use Process transcripts.</p>}
          </section>
        </main>
      </div>
    </DevScope>
  )
}

export default MemoriesView
