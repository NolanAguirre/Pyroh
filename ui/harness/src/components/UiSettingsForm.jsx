import { useEffect, useRef, useState } from 'react'
import { DevScope, FormRange, FormToggle } from 'component-library'
import { useWorkspaceApi } from '../common/workspaceApi'
import { uiSettingsLabels } from '../common/uiSettingsLabels'
import TtsVoiceSettings from '../common/TtsVoiceSettings'
import { getTtsMode, getTtsSelection } from '../common/ttsMode'
import WavenetSettings from './WavenetSettings'
import PushNotificationSettings from './PushNotificationSettings'
import { usePromptGroupingStore, usePromptGrouping } from '../common/promptGrouping'

const MIN_TRANSCRIPT_FONT_SIZE = 12
const MAX_TRANSCRIPT_FONT_SIZE = 24

const UiSettingsForm = ({ devId, transcriptFontSize, onTranscriptFontSize, maxSubagentDepth, onMaxSubagentDepth, ttsSpeed = 1, onTtsSpeed, ttsMode = 'cloud', onTtsMode, ttsVoice = '', ttsSpeakerId = '', onTtsSelection, ttsSelectionSaving, audioAutoSubmit = false, onAudioAutoSubmit, audioAutoSubmitSaving, toolSettings, error }) => {
  const api = useWorkspaceApi()
  const [spellcheckAvailable, setSpellcheckAvailable] = useState(null)
  const [spellcheckEnabled, setSpellcheckEnabled] = useState(null)
  const [spellcheckSaving, setSpellcheckSaving] = useState(false)
  const [spellcheckError, setSpellcheckError] = useState('')
  const [settingsLoadError, setSettingsLoadError] = useState('')
  const [voiceConfig, setVoiceConfig] = useState(null)
  // Whether the categorizer is configured, and the saved on/off choice.
  const [namingAvailable, setNamingAvailable] = useState(null)
  const [sessionNaming, setSessionNaming] = useState(true)
  const [namingError, setNamingError] = useState('')
  const [namingSaving, setNamingSaving] = useState(false)
  const namingBusy = useRef(false)
  const briefingBusy = useRef(false)
  const [briefingAgentsEnabled, setBriefingAgentsEnabled] = useState(null)
  const [briefingSystemPrompts, setBriefingSystemPrompts] = useState(true)
  const [briefingSettingsLoading, setBriefingSettingsLoading] = useState(true)
  const [briefingSettingsSaving, setBriefingSettingsSaving] = useState(false)
  const [briefingSettingsError, setBriefingSettingsError] = useState('')
  const promptGrouping = usePromptGroupingStore()
  const groupIncludedPrompts = usePromptGrouping()
  const [groupingSaving, setGroupingSaving] = useState(false)
  const [groupingError, setGroupingError] = useState('')
  const [showPluginDisabledPrompts, setShowPluginDisabledPrompts] = useState(null)
  const [promptVisibilitySaving, setPromptVisibilitySaving] = useState(false)
  const [promptVisibilityError, setPromptVisibilityError] = useState('')

  useEffect(() => {
    let cancelled = false
    api.getVoiceConfig()
      .then(config => {
        if (!cancelled) setVoiceConfig(config || {})
      })
      .catch(() => {
        if (!cancelled) setVoiceConfig({})
      })
    api
      .getConfig()
      .then((body) => {
        if (cancelled) return
        setSpellcheckAvailable(Boolean(body && body.spellcheck))
        setNamingAvailable(Boolean(body && body.sessionNaming))
      })
      .catch(() => {
        if (!cancelled) {
          setSpellcheckAvailable(null)
          setNamingAvailable(null)
        }
      })
    api
      .getUiSettings()
      .then(({ settings }) => {
        if (cancelled) return
        setSpellcheckEnabled(settings?.spellcheckEnabled ?? true)
        setBriefingAgentsEnabled(settings.briefingAgentsEnabled)
        setBriefingSystemPrompts(settings?.briefingSystemPrompts ?? true)
        setShowPluginDisabledPrompts(settings?.showPluginDisabledPrompts ?? false)
        if (!cancelled && settings && typeof settings.sessionNaming === 'boolean') setSessionNaming(settings.sessionNaming)
      })
      .catch((err) => {
        if (!cancelled) {
          setSettingsLoadError(err.message || String(err))
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBriefingSettingsLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const effectiveTtsMode = getTtsMode({ ttsMode }, voiceConfig)
  const ttsSelection = getTtsSelection({ ttsMode, ttsVoice, ttsSpeakerId }, effectiveTtsMode)

  const changeSpellcheck = async (next) => {
    setSpellcheckSaving(true)
    setSpellcheckError('')
    try {
      const { settings } = await api.setUiSettings({ spellcheckEnabled: next })
      setSpellcheckEnabled(settings.spellcheckEnabled ?? true)
    } catch (err) {
      setSpellcheckError(err.message || String(err))
    } finally {
      setSpellcheckSaving(false)
    }
  }

  const changeSessionNaming = async (next) => {
    if (briefingSettingsLoading || namingBusy.current) return
    namingBusy.current = true
    const previous = sessionNaming
    setSessionNaming(next)
    setNamingSaving(true)
    setNamingError('')
    try {
      await api.setUiSettings({ sessionNaming: next })
    } catch (err) {
      setSessionNaming(previous)
      setNamingError(err && err.message ? err.message : String(err))
    } finally {
      namingBusy.current = false
      setNamingSaving(false)
    }
  }

  const changeBriefingSetting = async (key, next) => {
    if (briefingSettingsLoading || briefingBusy.current) return
    briefingBusy.current = true
    setBriefingSettingsSaving(true)
    setBriefingSettingsError('')
    try {
      const { settings } = await api.setUiSettings({ [key]: next })
      setBriefingAgentsEnabled(settings.briefingAgentsEnabled)
      setBriefingSystemPrompts(settings.briefingSystemPrompts)
      if (key === 'briefingAgentsEnabled') window.dispatchEvent(new Event('harness:briefing-agents-changed'))
    } catch (err) {
      setBriefingSettingsError(err.message || String(err))
    } finally {
      briefingBusy.current = false
      setBriefingSettingsSaving(false)
    }
  }

  const changePromptVisibility = async next => {
    if (promptVisibilitySaving) return
    setPromptVisibilitySaving(true)
    setPromptVisibilityError('')
    try {
      const { settings } = await api.setUiSettings({ showPluginDisabledPrompts: next })
      setShowPluginDisabledPrompts(settings.showPluginDisabledPrompts)
      window.dispatchEvent(new Event('harness:prompt-visibility-changed'))
    } catch (err) {
      setPromptVisibilityError(err.message || String(err))
    } finally {
      setPromptVisibilitySaving(false)
    }
  }

  const changeGroupIncludedPrompts = async (next) => {
    if (groupingSaving) return
    setGroupingSaving(true)
    setGroupingError('')
    try {
      await promptGrouping.set(next)
    } catch (err) {
      setGroupingError(err.message || String(err))
    } finally {
      setGroupingSaving(false)
    }
  }

  return (
    <DevScope id={devId} state={{ transcriptFontSize, maxSubagentDepth, ttsSpeed, ttsMode, ttsVoice, ttsSpeakerId, audioAutoSubmit, spellcheckAvailable, spellcheckEnabled, namingAvailable, sessionNaming, briefingSystemPrompts }}>
      <form className="ui-settings" onSubmit={(event) => event.preventDefault()}>
        <div className="ui-settings__header">
          <h2>General settings</h2>
          <p className="hint">Global settings are saved on disk.</p>
        </div>
        <div className="ui-settings__body">
        <div className="ui-settings__general">
        <PushNotificationSettings />
        {toolSettings && <label className="field ui-settings__card">
          <span className="field__label">{uiSettingsLabels.inPageTools}</span>
          <FormToggle
            aria-label={uiSettingsLabels.inPageTools}
            disabled={toolSettings.inPageToolsSaving}
            field={{ value: toolSettings.inPageTools, onChange: (event) => toolSettings.onInPageTools(event.target.checked) }}
          />
          <span className="hint">Open terminal, editor, and Git beside chat. Turn off to open them as full pages.</span>
        </label>}
        <DevScope id="p4c8n2s" state={{ spellcheckAvailable, spellcheckEnabled }}>
          <label className="field ui-settings__card">
            <span className="field__label">{uiSettingsLabels.spellcheck}</span>
            <FormToggle
              aria-label={uiSettingsLabels.spellcheck}
              disabled={spellcheckEnabled == null || spellcheckSaving}
              field={{ value: spellcheckEnabled ?? true, onChange: (event) => changeSpellcheck(event.target.checked) }}
            />
            <span className="hint">Check spelling in session messages on the server.</span>
            {spellcheckAvailable === false && <span className="hint">Server spellcheck is unavailable.</span>}
            {spellcheckError && <span className="hint hint--error" role="alert">{spellcheckError}</span>}
          </label>
        </DevScope>
        <DevScope id="s5k9w3m" state={{ namingAvailable, sessionNaming }}>
          <label className="field ui-settings__card">
            <span className="field__label">{uiSettingsLabels.sessionNaming}</span>
            <FormToggle
              aria-label={uiSettingsLabels.sessionNaming}
              disabled={!namingAvailable || briefingSettingsLoading || namingSaving}
              field={{ value: sessionNaming, onChange: (event) => changeSessionNaming(event.target.checked) }}
            />
            {namingAvailable === false ? <span className="hint">Categorizer is not running.</span> : null}
          </label>
        </DevScope>
        <label className="field ui-settings__card">
          <span className="field__label">{uiSettingsLabels.briefingAgents}</span>
          <FormToggle
            aria-label={uiSettingsLabels.briefingAgents}
            disabled={briefingAgentsEnabled == null || briefingSettingsSaving}
            field={{ value: briefingAgentsEnabled, onChange: (event) => changeBriefingSetting('briefingAgentsEnabled', event.target.checked) }}
          />
          <span className="hint">Turn off to pause new session summaries, memory writes, briefs, and digests. Running jobs can finish. Saved briefs and memories stay available.</span>
        </label>
        <label className="field ui-settings__card">
          <span className="field__label">{uiSettingsLabels.briefingSystemPrompts}</span>
          <FormToggle
            aria-label={uiSettingsLabels.briefingSystemPrompts}
            disabled={!briefingAgentsEnabled || briefingSettingsLoading || briefingSettingsSaving}
            field={{ value: briefingSystemPrompts, onChange: (event) => changeBriefingSetting('briefingSystemPrompts', event.target.checked) }}
          />
          <span className="hint">Include detailed briefing instructions for format, comparisons, and coverage. Applies to the next requested briefing. Earlier instructions remain in its conversation history.</span>
        </label>
        {briefingSettingsError && <p className="hint hint--error" role="alert">{briefingSettingsError}</p>}
        <DevScope id="g7p2k4r" state={{ groupIncludedPrompts }}>
          <label className="field ui-settings__card">
            <span className="field__label">{uiSettingsLabels.groupIncludedPrompts}</span>
            <FormToggle
              aria-label={uiSettingsLabels.groupIncludedPrompts}
              disabled={groupingSaving}
              field={{ value: groupIncludedPrompts, onChange: (event) => changeGroupIncludedPrompts(event.target.checked) }}
            />
            <span className="hint">Show harness instructions, added context, and rewrites in one drop-down under your message.</span>
            {groupingError ? <span className="hint hint--error" role="alert">{groupingError}</span> : null}
          </label>
        </DevScope>
        <label className="field ui-settings__card">
          <span className="field__label">{uiSettingsLabels.showPluginDisabledPrompts}</span>
          <FormToggle
            aria-label={uiSettingsLabels.showPluginDisabledPrompts}
            disabled={showPluginDisabledPrompts == null || promptVisibilitySaving}
            field={{ value: showPluginDisabledPrompts ?? false, onChange: event => changePromptVisibility(event.target.checked) }}
          />
          <span className="hint">Show prompts disabled by global or workspace plugins in the prompt box.</span>
          {promptVisibilityError && <span className="hint hint--error" role="alert">{promptVisibilityError}</span>}
        </label>
        <label className="field ui-settings__card">
          <span className="field__label">{uiSettingsLabels.audioAutoSubmit}</span>
          <FormToggle
            aria-label={uiSettingsLabels.audioAutoSubmit}
            disabled={audioAutoSubmitSaving}
            field={{ value: audioAutoSubmit, onChange: (event) => onAudioAutoSubmit(event.target.checked) }}
          />
          <span className="hint">Send the prompt, including existing text, after recording finishes transcribing.</span>
        </label>
        <label className="field ui-settings__card">
          <span className="field__label">{uiSettingsLabels.ttsSpeed}: {ttsSpeed}×</span>
          <FormRange
            min={0.5}
            max={2}
            step={0.1}
            showValue={false}
            aria-label={uiSettingsLabels.ttsSpeed}
            aria-valuetext={`${ttsSpeed} times normal speed`}
            field={{ name: 'ttsSpeed', value: ttsSpeed, onChange: (event) => onTtsSpeed(event.target.value) }}
          />
          <span className="hint">Below 1× is slower. Above 1× is faster; try 1.5× for faster speech. Applies to new Harness read-aloud and briefings. Audio already generated keeps its original speed.</span>
        </label>
        <div className="ui-settings__card">
          {voiceConfig?.wavenetAvailable === true && <label className="field">
            <span className="field__label">Text-to-speech: {effectiveTtsMode === 'cloud' ? 'Cloud' : 'Local'}</span>
            <FormToggle
              aria-label={uiSettingsLabels.cloudTts}
              disabled={ttsSelectionSaving}
              field={{ value: effectiveTtsMode === 'cloud', onChange: event => onTtsMode(event.target.checked ? 'cloud' : 'local') }}
            />
            <span className="hint">Turn on for WaveNet cloud speech. Turn off for local speech.</span>
          </label>}
          {voiceConfig && <TtsVoiceSettings key={`${ttsMode}:${effectiveTtsMode}`} client={api}
            timeoutMs={effectiveTtsMode === 'cloud' ? null : 5000}
            voice={ttsSelection.voice} speakerId={ttsSelection.speakerId}
            onChange={patch => onTtsSelection({ ...patch, ttsMode: effectiveTtsMode })} disabled={ttsSelectionSaving} />}
          {voiceConfig && effectiveTtsMode === 'cloud' && <WavenetSettings client={api} disabled={ttsSelectionSaving} />}
        </div>
        <DevScope id="d8w1j4r" state={{ transcriptFontSize }}>
          <label className="field ui-settings__card">
            <span className="field__label">{uiSettingsLabels.transcriptFontSize}</span>
            <FormRange
              min={MIN_TRANSCRIPT_FONT_SIZE}
              max={MAX_TRANSCRIPT_FONT_SIZE}
              step={1}
              aria-label={uiSettingsLabels.transcriptFontSize}
              field={{
                name: 'transcriptFontSize',
                value: transcriptFontSize,
                onChange: (event) => onTranscriptFontSize(event.target.value),
              }}
            />
          </label>
        </DevScope>
        <DevScope id="q6n2s8d" state={{ maxSubagentDepth }}>
          <label className="field ui-settings__card">
            <span className="field__label">{uiSettingsLabels.maxSubagentDepth}: {maxSubagentDepth}</span>
            <FormRange
              min={0}
              max={10}
              step={1}
              aria-label={uiSettingsLabels.maxSubagentDepth}
              field={{
                name: 'maxSubagentDepth',
                value: maxSubagentDepth,
                onChange: (event) => onMaxSubagentDepth(event.target.value),
              }}
            />
            <span className="hint">Root depth is 0. Limit 0 disables delegation; 1 allows children; 2 lets children delegate once.</span>
          </label>
        </DevScope>
        {settingsLoadError && <p className="hint hint--error" role="alert">{settingsLoadError}</p>}
        {namingError ? <p className="hint hint--error" role="alert">{namingError}</p> : null}
        {error ? <p className="hint hint--error" role="alert">{error}</p> : null}
        </div>
        </div>
      </form>
    </DevScope>
  )
}

export default UiSettingsForm
