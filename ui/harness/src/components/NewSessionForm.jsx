import { useEffect, useMemo, useRef, useState } from 'react'
import {
  DropdownTypeahead,
  DropdownTypeaheadTrigger,
  DropdownTypeaheadMenu,
  Button,
  DevScope,
  sessionModelOptions,
  updateSessionPreset,
} from 'component-library'
import { apiFor } from '../api'
import useProviders from '../useProviders'
import CodexSettings from './CodexSettings'
import GrokSettings from './GrokSettings'
import ClaudeSettings from './ClaudeSettings'
import ProviderPicker from '../common/ProviderPicker'
import ModelPicker from '../common/ModelPicker'
import { DEFAULT_PROVIDER, DEFAULT_CODEX_SETTINGS, DEFAULT_GROK_SETTINGS, DEFAULT_CLAUDE_SETTINGS, defaultSessionModel, providerSessionDefaults } from '../newSessionDefaults'

const defaultLabels = {
  provider: 'Global provider',
  model: 'Saved model',
  workspace: 'Workspace',
}

const NewSessionForm = ({ workspace, workspaces, defaults = {}, providers, ...props }) => {
  const initialWorkspaceId = defaults.workspaceId || workspace?.id || ''
  const [workspaceId, setWorkspaceId] = useState(initialWorkspaceId)
  const selectedWorkspace = workspaces?.find(item => item.id === workspaceId) || workspace
  const api = apiFor(selectedWorkspace?.id)
  const catalog = useProviders(selectedWorkspace?.id, api.machine === api.machineOf(initialWorkspaceId) ? providers : undefined)

  return (
    <SessionForm
      key={selectedWorkspace?.id || ''}
      {...props}
      api={api}
      providers={catalog}
      defaults={defaults}
      workspaces={workspaces}
      workspaceId={workspaceId}
      setWorkspaceId={setWorkspaceId}
      selectedWorkspace={selectedWorkspace}
    />
  )
}

const SessionForm = ({
  devId,
  api,
  providers,
  selectedWorkspace,
  workspaces,
  workspaceId,
  setWorkspaceId,
  defaults,
  title = 'New Session',
  submitLabel = 'Create Session',
  afterCreate,
  reuseSessionOnRetry = false,
  onBusyChange,
  popup,
  onCreated,
}) => {
  const [context, setContext] = useState(() => api.cachedSessionDefaults()?.harness)
  const [overrides, setOverrides] = useState(defaults)
  const provider = overrides.provider || context?.provider || DEFAULT_PROVIDER
  const preset = providerSessionDefaults(context, provider, providers)
  const explicitModel = 'model' in overrides
  const model = explicitModel ? overrides.model ?? null : preset.model
  const options = explicitModel ? { [provider]: sessionModelOptions(preset, model) } : preset
  const codex = { ...DEFAULT_CODEX_SETTINGS, reasoningEffort: '', ...options.codex, ...overrides.codex }
  const grok = { ...DEFAULT_GROK_SETTINGS, ...options.grok, ...overrides.grok }
  const claude = { ...DEFAULT_CLAUDE_SETTINGS, ...options.claude, ...overrides.claude }
  const settings = { codex, grok, claude }[provider]
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [createdSession, setCreatedSession] = useState(null)
  const [defaultsError, setDefaultsError] = useState('')
  const [defaultsAttempt, setDefaultsAttempt] = useState(0)
  const [savingScope, setSavingScope] = useState(null)
  const savingDefaults = Boolean(savingScope)
  const [saveDefaultsError, setSaveDefaultsError] = useState('')
  const [savedScope, setSavedScope] = useState(null)
  const [modelFavorites, setModelFavorites] = useState({})
  const [favoritesReady, setFavoritesReady] = useState(false)
  const [favoritesAttempt, setFavoritesAttempt] = useState(0)
  const [favoriteBusy, setFavoriteBusy] = useState(false)
  const [favoriteError, setFavoriteError] = useState('')
  const favoriteLock = useRef(false)
  const submissionLock = useRef(false)

  const workspaceOptions = (workspaces || []).map((item) => ({ value: item.id, displayValue: item.name }))
  const defaultsReady = Boolean(context)

  useEffect(() => {
    let cancelled = false
    setFavoriteError('')
    setFavoritesReady(false)
    setModelFavorites({})
    api.getUiSettings()
      .then(({ settings }) => {
        if (cancelled) return
        setModelFavorites(settings.modelFavorites || {})
        setFavoritesReady(true)
      })
      .catch(err => {
        if (!cancelled) setFavoriteError(`Could not load model favorites: ${err.message || String(err)}`)
      })
    return () => { cancelled = true }
  }, [api, favoritesAttempt])

  useEffect(() => {
    setSaveDefaultsError('')
    setSavedScope(null)
  }, [selectedWorkspace?.id, defaultsAttempt, overrides])

  useEffect(() => {
    let cancelled = false
    setDefaultsError('')
    api.preloadSessionDefaults()
      .then(config => {
        if (!cancelled && !submissionLock.current) setContext(config.harness)
      })
      .catch(err => { if (!cancelled && !context) setDefaultsError(err.message) })
    return () => { cancelled = true }
  }, [api, defaultsAttempt])

  const current = useMemo(
    () => providers.find((p) => p.id === provider),
    [providers, provider],
  )

  const providerFavorites = modelFavorites[provider] || []
  const modelFavorite = Boolean(model && providerFavorites.includes(model))

  const toggleModelFavorite = async () => {
    if (!model || !favoritesReady || favoriteLock.current || submissionLock.current || !defaultsReady || createdSession) return
    favoriteLock.current = true
    setFavoriteBusy(true)
    setFavoriteError('')
    try {
      const { settings: latest } = await api.getUiSettings()
      const favorites = latest.modelFavorites?.[provider] || []
      const next = modelFavorite ? favorites.filter(id => id !== model) : [...new Set([...favorites, model])]
      const { settings } = await api.setUiSettings({ modelFavorites: { [provider]: next } })
      setModelFavorites(settings.modelFavorites || {})
    } catch (err) {
      setFavoriteError(`Could not save model favorites: ${err.message || String(err)}`)
    } finally {
      favoriteLock.current = false
      setFavoriteBusy(false)
    }
  }

  const implemented = Boolean(current?.implemented)
  const selectedModel = current?.models?.find(entry => entry.id === model) || defaultSessionModel(current)

  const changeSetting = (currentSettings, value) => {
    if (submissionLock.current || createdSession) return
    setError(null)
    const changes = Object.fromEntries(Object.entries(value).filter(([key, next]) => currentSettings[key] !== next))
    setOverrides({ ...overrides, provider, [provider]: { ...overrides[provider], ...changes } })
  }

  const saveDisabled = busy || savingDefaults || !defaultsReady || Boolean(createdSession) || !implemented || !selectedWorkspace || Boolean(current?.error)
  const saveDefaults = async scope => {
    if (submissionLock.current || saveDisabled || (scope === 'model' && (!model || !settings))) return
    submissionLock.current = true
    setSavingScope(scope)
    onBusyChange?.(true)
    setSaveDefaultsError('')
    setSavedScope(null)
    try {
      const config = await api.getSessionDefaults(selectedWorkspace.id)
      const previous = providerSessionDefaults(config.harness, provider, providers)
      const next = scope === 'model'
        ? { ...previous, models: { ...previous.models, [model]: settings } }
        : { ...previous, model: model || null, ...(settings ? { [provider]: settings } : {}) }
      const saved = await api.saveSessionDefaults({
        ...config,
        harness: updateSessionPreset(config.harness, next),
      }, selectedWorkspace.id)
      setContext(saved.harness)
      setSavedScope(scope)
    } catch (err) {
      setSaveDefaultsError(err.message)
    } finally {
      submissionLock.current = false
      setSavingScope(null)
      onBusyChange?.(false)
    }
  }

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
        ...(settings ? { [provider]: settings } : {}),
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

        <div className="new-session__settings" inert={busy || savingDefaults || Boolean(createdSession)}>
        {workspaceOptions.length > 0 && (
          <DevScope id="w5k2n8r" state={{ workspaceId }}>
            <div className="field">
              <span className="field__label">Workspace</span>
              <DropdownTypeahead
                defaultValue={workspaceId}
                options={workspaceOptions}
                change={value => {
                  if (submissionLock.current || createdSession) return
                  setError(null)
                  setWorkspaceId(value)
                }}
              >
                <DropdownTypeaheadTrigger />
                <DropdownTypeaheadMenu />
              </DropdownTypeahead>
            </div>
          </DevScope>
        )}

        <DevScope id="hr9d2h5" state={{ provider }}>
          <div className="field">
            <span className="field__label">Provider</span>
            <ProviderPicker
              value={provider}
              providers={providers}
              disabled={busy || savingDefaults || Boolean(createdSession)}
              onChange={(value) => {
                if (submissionLock.current || createdSession) return
                setError(null)
                setOverrides({ provider: value })
              }}
            />
          </div>
        </DevScope>

        <DevScope id="hr1s7b3" state={{ model, favorite: modelFavorite, favoriteBusy }}>
          <div className="field">
            <span className="field__label">Model</span>
            <div className="row new-session__model-selector">
            <div className="new-session__model-picker">
            <ModelPicker
              provider={current}
              value={model}
              favorites={providerFavorites}
              allowDefault
              onChange={(value) => {
                if (submissionLock.current || createdSession) return
                setError(null)
                const next = { provider, model: value || null }
                if (overrides[provider] && !Object.hasOwn(preset.models || {}, value)) {
                  next[provider] = { ...overrides[provider] }
                  delete next[provider].reasoningEffort
                }
                setOverrides(next)
              }}
            />
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              addClassName="new-session__model-favorite"
              title={modelFavorite ? 'Remove model from favorites' : 'Favorite model'}
              aria-label={modelFavorite ? 'Remove model from favorites' : 'Favorite model'}
              aria-pressed={modelFavorite}
              disabled={!model || !favoritesReady || favoriteBusy || busy || savingDefaults || !defaultsReady || Boolean(createdSession)}
              onClick={toggleModelFavorite}
            >
              <span aria-hidden="true">{modelFavorite ? '★' : '☆'}</span>
            </Button>
            </div>
            {favoriteBusy ? <span className="hint" role="status">Saving model favorites…</span> : null}
            {favoriteError ? <p className="hint hint--error" role="alert">{favoriteError}</p> : null}
            {!favoritesReady && favoriteError ? (
              <Button type="button" size="sm" onClick={() => setFavoritesAttempt(previous => previous + 1)}>Retry loading favorites</Button>
            ) : null}
          </div>
        </DevScope>

        <div className={`new-session__provider-settings new-session__provider-settings--${source}`}>
          {defaultsReady && (
            <div className="new-session__source" role="status">
              {sourceLabel}
            </div>
          )}
          <div className={provider === 'codex' ? undefined : 'is-inactive'} inert={provider !== 'codex'}>
            <CodexSettings devId="t3q8j5n" value={codex} model={selectedModel} onChange={value => changeSetting(codex, value)} />
          </div>
          <div className={provider === 'grok' ? undefined : 'is-inactive'} inert={provider !== 'grok'}>
            <GrokSettings devId="m4x8r1q" value={grok} model={selectedModel} onChange={value => changeSetting(grok, value)} />
          </div>
          <div className={provider === 'claude' ? undefined : 'is-inactive'} inert={provider !== 'claude'}>
            <ClaudeSettings devId="c46cfdw" value={claude} model={selectedModel} onChange={value => changeSetting(claude, value)} />
          </div>
          <div className={provider === 'cursor' ? undefined : 'is-inactive'} inert={provider !== 'cursor'}>
            <div className="provider-settings provider-settings--single">
              <p className="hint">Cursor loads your workspace configuration, rules, and connected MCP tools.</p>
            </div>
          </div>
          <div className={provider === 'google' ? undefined : 'is-inactive'} inert={provider !== 'google'}>
            <div className="provider-settings provider-settings--single">
              <p className="hint">{current?.error || 'Google uses your local CLI sign-in. Native forks are unavailable.'}</p>
            </div>
          </div>
        </div>
        {current?.error && <p className="hint hint--error">{current.error}</p>}
        {!implemented && (
          <p className="hint hint--warn">This provider is not implemented yet.</p>
        )}
        </div>
        <div className="row new-session__defaults">
          <Button
            type="button"
            size="sm"
            title="Save the model and settings for this provider across workspaces"
            onClick={() => saveDefaults('provider')}
            loading={savingScope === 'provider'}
            disabled={saveDisabled}
          >
            Save global defaults
          </Button>
          {settings && (
            <Button
              type="button"
              size="sm"
              title={model ? 'Save settings for this model without changing provider defaults' : 'Select a model to save its settings'}
              onClick={() => saveDefaults('model')}
              loading={savingScope === 'model'}
              disabled={saveDisabled || !model}
            >
              Save model defaults
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            title={`Save this provider’s model and settings for ${selectedWorkspace?.name || 'this workspace'} only`}
            onClick={() => saveDefaults('workspace')}
            loading={savingScope === 'workspace'}
            disabled={saveDisabled}
          >
            Save workspace defaults
          </Button>
          {savingDefaults ? <span className="hint" role="status">Saving {defaultLabels[savingScope].toLowerCase()} defaults…</span> : null}
          {savedScope ? <span className="hint" role="status">{defaultLabels[savedScope]} defaults saved.</span> : null}
        </div>
        {saveDefaultsError ? <p className="hint hint--error" role="alert">{saveDefaultsError}</p> : null}
        {!defaultsReady && !defaultsError ? <p className="hint" role="status">Loading session defaults…</p> : null}
        {defaultsError ? <p className="hint hint--error" role="alert">{defaultsError}</p> : null}
        {defaultsError ? <Button type="button" onClick={() => setDefaultsAttempt(previous => previous + 1)}>Retry loading defaults</Button> : null}
        {error && <p className="hint hint--error" role="alert">{error}</p>}
        {error && createdSession && <p className="hint">Session {createdSession.id} already exists. Retry continues with this session.</p>}

        <div className="new-session__actions">
          {popup && (
            <Button variant="ghost" size="sm" disabled={busy || savingDefaults} onClick={() => popup.close()} devId="q4v8b1e">
              Cancel
            </Button>
          )}
          <Button
            variant="primary"
            onClick={submit}
            loading={busy}
            disabled={busy || savingDefaults || !defaultsReady || !implemented || !selectedWorkspace || Boolean(current?.error)}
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
