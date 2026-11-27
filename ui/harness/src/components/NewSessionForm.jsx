import { useEffect, useMemo, useRef, useState } from 'react'
import {
  DropdownTypeahead,
  DropdownTypeaheadTrigger,
  DropdownTypeaheadMenu,
  Button,
  DevScope,
} from 'component-library'
import api from '../api'
import CodexSettings from './CodexSettings'
import GrokSettings from './GrokSettings'
import ClaudeSettings from './ClaudeSettings'
import ProviderPicker from '../common/ProviderPicker'
import { DEFAULT_PROVIDER, DEFAULT_CODEX_SETTINGS, DEFAULT_GROK_SETTINGS, DEFAULT_CLAUDE_SETTINGS, providerSessionDefaults } from '../newSessionDefaults'

const NewSessionForm = ({
  devId,
  providers = [],
  workspace,
  workspaces,
  defaults = {},
  title = 'New Session',
  submitLabel = 'Create Session',
  afterCreate,
  reuseSessionOnRetry = false,
  onBusyChange,
  popup,
  onCreated,
}) => {
  const [workspaceId, setWorkspaceId] = useState(defaults.workspaceId || workspace?.id || '')
  const [provider, setProvider] = useState(defaults.provider || DEFAULT_PROVIDER)
  const [model, setModel] = useState(defaults.model || '')
  const [codex, setCodex] = useState({ ...DEFAULT_CODEX_SETTINGS, ...defaults.codex })
  const [grok, setGrok] = useState({ ...DEFAULT_GROK_SETTINGS, ...defaults.grok })
  const [claude, setClaude] = useState({ ...DEFAULT_CLAUDE_SETTINGS, ...defaults.claude })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [createdSession, setCreatedSession] = useState(null)
  const [loadedDefaults, setLoadedDefaults] = useState(null)
  const [defaultsError, setDefaultsError] = useState('')
  const [defaultsAttempt, setDefaultsAttempt] = useState(0)
  const initialDefaults = useRef(defaults)
  const submissionLock = useRef(false)

  const selectedWorkspace = workspaces?.find((item) => item.id === workspaceId) || workspace
  const workspaceOptions = (workspaces || []).map((item) => ({ value: item.id, displayValue: item.name }))
  const defaultsMachine = api.machineOf(selectedWorkspace?.id)
  const defaultsReady = loadedDefaults?.machine === defaultsMachine && loadedDefaults?.attempt === defaultsAttempt

  useEffect(() => {
    let cancelled = false
    setDefaultsError('')
    setLoadedDefaults(null)
    api.getSessionDefaults(selectedWorkspace?.id)
      .then(config => {
        if (cancelled) return
        const overrides = initialDefaults.current
        const preset = providerSessionDefaults(config.harness, overrides.provider || config.harness.provider, providers)
        const options = { ...preset, ...overrides }
        setProvider(options.provider)
        setModel(options.model ?? null)
        setCodex({ ...DEFAULT_CODEX_SETTINGS, reasoningEffort: '', ...preset.codex, ...overrides.codex })
        setGrok({ ...DEFAULT_GROK_SETTINGS, ...preset.grok, ...overrides.grok })
        setClaude({ ...DEFAULT_CLAUDE_SETTINGS, ...preset.claude, ...overrides.claude })
        setLoadedDefaults({ machine: defaultsMachine, attempt: defaultsAttempt, context: config.harness })
      })
      .catch(err => { if (!cancelled) setDefaultsError(err.message) })
    return () => { cancelled = true }
  }, [defaultsMachine, defaultsAttempt])

  const current = useMemo(
    () => providers.find((p) => p.id === provider),
    [providers, provider],
  )

  const modelOptions = [
    { value: '', displayValue: 'Provider default' },
    ...(model && !current?.models?.some(entry => entry.id === model) ? [{ value: model, displayValue: model }] : []),
    ...(current?.models || []).map(entry => ({ value: entry.id, displayValue: entry.displayName || entry.id })),
  ]

  const defaultModelId = provider === 'cursor'
    ? (current?.models?.find((entry) => entry.id === 'grok-4.7')?.id || current?.models?.[0]?.id || '')
    : (current?.models?.find(entry => entry.isDefault)?.id || current?.models?.[0]?.id || '')

  const implemented = Boolean(current?.implemented)
  const selectedModel = current?.models?.find((entry) => entry.id === model) || current?.models?.find((entry) => entry.id === defaultModelId) || current?.models?.[0]

  const submit = async () => {
    if (submissionLock.current || !defaultsReady) return
    if (!selectedWorkspace) {
      setError('Create a workspace first')
      return
    }
    submissionLock.current = true
    setBusy(true)
    onBusyChange?.(true)
    setError(null)
    try {
      const chosenModel = model || null
      const { session } = createdSession ? { session: createdSession } : await api.createSession({
        workspaceId: selectedWorkspace.id,
        provider,
        model: chosenModel,
        ...(provider === 'codex' ? { codex } : {}),
        ...(provider === 'grok' ? { grok } : {}),
        ...(provider === 'claude' ? { claude } : {}),
      })
      if (reuseSessionOnRetry) setCreatedSession(session)
      if (afterCreate) await afterCreate(session)
      if (onCreated) onCreated(session)
      if (popup && popup.close) popup.close()
    } catch (err) {
      setError(err.message)
    } finally {
      submissionLock.current = false
      setBusy(false)
      onBusyChange?.(false)
    }
  }

  return (
    <DevScope id={devId} state={{ provider, model, busy, error: Boolean(error) }}>
      <div className="new-session">
        <div className="new-session__header">
          <h2>{title}</h2>
          {selectedWorkspace && (
            <p className="hint new-session__workspace-hint">
              <strong>{selectedWorkspace.name}</strong> · <code>{selectedWorkspace.cwd}</code>
            </p>
          )}
        </div>

        <div className="new-session__settings" inert={busy || Boolean(createdSession)}>
        {workspaceOptions.length > 0 && (
          <DevScope id="w5k2n8r" state={{ workspaceId }}>
            <div className="field">
              <span className="field__label">Workspace</span>
              <DropdownTypeahead
                defaultValue={workspaceId}
                options={workspaceOptions}
                change={setWorkspaceId}
              >
                <DropdownTypeaheadTrigger />
                <DropdownTypeaheadMenu />
              </DropdownTypeahead>
            </div>
          </DevScope>
        )}

        <div className="new-session__settings" inert={!defaultsReady}>
        <DevScope id="hr9d2h5" state={{ provider }}>
          <div className="field">
            <span className="field__label">Provider</span>
            <ProviderPicker
              value={provider}
              providers={providers}
              onChange={(value) => {
                const preset = providerSessionDefaults(loadedDefaults?.context, value, providers)
                setProvider(value)
                setModel(preset.model)
                setCodex({ ...DEFAULT_CODEX_SETTINGS, reasoningEffort: '', ...preset.codex })
                setGrok({ ...DEFAULT_GROK_SETTINGS, ...preset.grok })
                setClaude({ ...DEFAULT_CLAUDE_SETTINGS, ...preset.claude })
              }}
            />
          </div>
        </DevScope>

        <DevScope id="hr1s7b3" state={{ model }}>
          <div className="field">
            <span className="field__label">Model</span>
            <DropdownTypeahead
              key={`${provider}:${model || ''}`}
              defaultValue={model || ''}
              options={modelOptions.length ? modelOptions : [{ value: '', displayValue: 'default' }]}
              change={(value) => {
                setModel(value)
                setCodex((prev) => ({ ...prev, reasoningEffort: '' }))
                setGrok((prev) => ({ ...prev, reasoningEffort: '' }))
                setClaude((prev) => ({ ...prev, reasoningEffort: '' }))
              }}
            >
              <DropdownTypeaheadTrigger />
              <DropdownTypeaheadMenu />
            </DropdownTypeahead>
          </div>
        </DevScope>

        <div className="new-session__provider-settings">
          <div className={provider === 'codex' ? undefined : 'is-inactive'} inert={provider !== 'codex'}>
            <CodexSettings devId="t3q8j5n" value={codex} model={selectedModel} onChange={setCodex} />
          </div>
          <div className={provider === 'grok' ? undefined : 'is-inactive'} inert={provider !== 'grok'}>
            <GrokSettings devId="m4x8r1q" value={grok} model={selectedModel} onChange={setGrok} />
          </div>
          <div className={provider === 'claude' ? undefined : 'is-inactive'} inert={provider !== 'claude'}>
            <ClaudeSettings devId="c46cfdw" value={claude} model={selectedModel} onChange={setClaude} />
          </div>
          <div className={provider === 'cursor' ? undefined : 'is-inactive'} inert={provider !== 'cursor'}>
            <div className="provider-settings provider-settings--single">
              <p className="hint">Cursor loads your workspace configuration, rules, and connected MCP tools.</p>
            </div>
          </div>
        </div>
        {current?.error && <p className="hint hint--error">{current.error}</p>}
        {!implemented && (
          <p className="hint hint--warn">This provider is not implemented yet.</p>
        )}
        </div>
        </div>
        {!defaultsReady && !defaultsError ? <p className="hint" role="status">Loading session defaults…</p> : null}
        {defaultsError ? <p className="hint hint--error" role="alert">{defaultsError}</p> : null}
        {defaultsError ? <Button type="button" onClick={() => setDefaultsAttempt(previous => previous + 1)}>Retry loading defaults</Button> : null}
        {error && <p className="hint hint--error" role="alert">{error}</p>}
        {error && createdSession && <p className="hint">Session {createdSession.id} already exists. Retry continues with this session.</p>}

        <div className="new-session__actions">
          {popup && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => popup.close()} devId="q4v8b1e">
              Cancel
            </Button>
          )}
          <Button
            variant="primary"
            onClick={submit}
            loading={busy}
            disabled={busy || !defaultsReady || !implemented || !selectedWorkspace || Boolean(current?.error)}
            devId="hr0x6m8"
          >
            {error && createdSession ? 'Retry' : submitLabel}
          </Button>
        </div>
      </div>
    </DevScope>
  )
}

export default NewSessionForm
