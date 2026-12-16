import { useEffect, useRef, useState } from 'react'
import { Button, Card, CardHeader, CardSection, DevScope } from 'component-library'
import { getModelSettings } from '../../api/index.js'
import { useWorkspaceApi, useWorkspaceId } from '../../common/workspaceApi'
import useProviders from '../../useProviders'
import ModelSettingTarget, { getModelSettingTargetError } from '../../common/ModelSettingTarget'

const EXTRACT_SETTING = 'memory-extract:extract'
const SESSION_LIMIT = 50
const TARGET_RULES = { allowInherit: true, mode: 'ask' }
const SESSION_ID = /s_[A-Za-z0-9]+(?:@[A-Za-z0-9_-]+)?/g

const parseSessionIds = (text) => {
  const seen = new Set()
  const ids = []
  for (const id of text.match(SESSION_ID) || []) {
    if (seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

const runFields = (target, focus) => {
  const prompt = focus.trim()
  if (target?.model === 'inherit') return { mode: 'memory-extract', prompt, model: 'inherit' }
  const fields = {
    mode: 'memory-extract',
    prompt,
    provider: target.provider,
    model: target.model ?? null,
  }
  for (const key of ['codex', 'grok', 'claude']) {
    if (target[key]) fields[key] = target[key]
  }
  return fields
}

const MemoryProcess = ({ seed = '', onOpenSession, onBusyChange }) => {
  const workspaceId = useWorkspaceId()
  const api = useWorkspaceApi()
  const providers = useProviders(workspaceId)
  const [sessionsText, setSessionsText] = useState(seed)
  const [focus, setFocus] = useState('')
  const [target, setTarget] = useState({ model: 'inherit' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [results, setResults] = useState([])
  const edited = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      onBusyChange(false)
    }
  }, [onBusyChange])

  useEffect(() => {
    const controller = new AbortController()
    getModelSettings(workspaceId, { signal: controller.signal })
      .then((body) => {
        if (edited.current || !mounted.current) return
        const setting = (body.settings || []).find((item) => item.id === EXTRACT_SETTING)
        if (setting?.value) setTarget(setting.value)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [workspaceId])

  const ids = parseSessionIds(sessionsText)
  const targetError = getModelSettingTargetError(target, TARGET_RULES)

  const changeTarget = (next) => {
    edited.current = true
    setTarget(next)
    setError('')
  }

  const setBusyState = (value) => {
    setBusy(value)
    onBusyChange(value)
  }

  const start = async (selected) => {
    if (busy) return
    if (targetError) {
      setError(targetError)
      return
    }
    if (!selected.length) {
      setError('Paste a session id, such as s_…, or a session link.')
      return
    }
    if (selected.length > SESSION_LIMIT) {
      setError(`Paste at most ${SESSION_LIMIT} session ids.`)
      return
    }
    setError('')
    setBusyState(true)
    setResults(selected.map((sessionId) => ({ sessionId, status: 'waiting' })))
    const body = runFields(target, focus)
    for (const sessionId of selected) {
      if (mounted.current) {
        setResults((prev) => prev.map((item) => (
          item.sessionId === sessionId ? { ...item, status: 'running' } : item
        )))
      }
      try {
        const data = await api.run(sessionId, body)
        const childId = data.session?.id || data.run?.sessionId || ''
        if (!mounted.current) continue
        setResults((prev) => prev.map((item) => (
          item.sessionId === sessionId ? { ...item, status: 'started', childId } : item
        )))
      } catch (err) {
        if (!mounted.current) continue
        setResults((prev) => prev.map((item) => (
          item.sessionId === sessionId ? { ...item, status: 'failed', message: err.message } : item
        )))
      }
    }
    if (mounted.current) setBusyState(false)
  }

  return (
    <DevScope id="m8n3d6q" state={{ count: ids.length, busy }}>
      <form className="memories__form column" onSubmit={(event) => event.preventDefault()} aria-busy={busy}>
        <Card>
          <CardHeader>
            <span className="memories__detail-title">Process transcripts</span>
          </CardHeader>
          <CardSection>
            <label className="field">
              <span className="field__label">Session ids</span>
              <textarea
                className="form__textarea memories__textarea"
                rows={6}
                value={sessionsText}
                disabled={busy}
                placeholder="Paste one session id, or several, one per line"
                onChange={(event) => {
                  setSessionsText(event.target.value)
                  setError('')
                }}
              />
            </label>
            <p className="hint">
              {ids.length ? `${ids.length} session id${ids.length === 1 ? '' : 's'} found.` : 'No session id yet.'}
              {' '}Each id starts one extract run. That run reads the session transcript and writes memories.
            </p>
          </CardSection>
          <CardSection>
            <label className="field">
              <span className="field__label">Focus (optional)</span>
              <textarea
                className="form__textarea memories__textarea"
                rows={3}
                value={focus}
                disabled={busy}
                placeholder="Optional focus for memory extraction"
                onChange={(event) => setFocus(event.target.value)}
              />
            </label>
          </CardSection>
          <CardSection>
            <ModelSettingTarget
              value={target}
              onChange={changeTarget}
              providers={providers}
              allowInherit
              mode="ask"
              disabled={busy}
              label="Extract memories"
              devId="m3e7k1p"
            />
            <p className="hint">Inherit uses the source session provider and model. This starts from the saved Extract memories setting.</p>
          </CardSection>
          <CardSection>
            {error && <p className="memories__error" role="alert">{error}</p>}
            <div className="memories__actions">
              <Button
                devId="m1w5h7e"
                type="button"
                variant="primary"
                size="sm"
                disabled={busy || ids.length !== 1 || Boolean(targetError)}
                onClick={() => start(ids)}
              >
                Process session
              </Button>
              <Button
                devId="m2y6t9a"
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy || ids.length < 2 || Boolean(targetError)}
                onClick={() => start(ids)}
              >
                {busy ? 'Starting…' : 'Process sessions'}
              </Button>
            </div>
          </CardSection>
          {results.length ? (
            <CardSection>
              <ul className="memories__results" aria-live="polite">
                {results.map((item) => (
                  <li key={item.sessionId} className="memories__result row">
                    <code>{item.sessionId}</code>
                    <span>{item.status === 'running' ? 'Starting' : item.status === 'started' ? 'Started' : item.status === 'failed' ? 'Failed' : 'Waiting'}</span>
                    {item.childId && onOpenSession ? (
                      <button
                        type="button"
                        className="memories__session"
                        onClick={async () => {
                          try {
                            await onOpenSession(item.childId)
                          } catch (err) {
                            setError(err.message)
                          }
                        }}
                      >
                        Open extract
                      </button>
                    ) : null}
                    {item.message ? <span className="memories__error">{item.message}</span> : null}
                  </li>
                ))}
              </ul>
            </CardSection>
          ) : null}
        </Card>
      </form>
    </DevScope>
  )
}

export default MemoryProcess
