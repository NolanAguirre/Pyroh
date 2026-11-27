import { useEffect, useRef, useState } from 'react'
import { DevScope, FormRange, FormToggle, Tab, TabList, TabsDisplay } from 'component-library'
import api from '../api'
import TtsVoiceSettings from '../common/TtsVoiceSettings'
import { getTtsMode, getTtsSelection } from '../common/ttsMode'
import HotkeySettings from './HotkeySettings'
import RemoteSettings from './RemoteSettings'
import SessionDefaultsSettings from './SessionDefaultsSettings'
import ModelSettings from './ModelSettings'
import WavenetSettings from './WavenetSettings'

const MIN_TRANSCRIPT_FONT_SIZE = 12
const MAX_TRANSCRIPT_FONT_SIZE = 24

const UiSettingsForm = ({ devId, workspaceId, transcriptFontSize, onTranscriptFontSize, maxSubagentDepth, onMaxSubagentDepth, ttsSpeed = 1, onTtsSpeed, ttsMode = 'cloud', onTtsMode, ttsVoice = '', ttsSpeakerId = '', onTtsSelection, ttsSelectionSaving, audioAutoSubmit = false, onAudioAutoSubmit, audioAutoSubmitSaving, error, hotkeySettings }) => {
  const [tab, setTab] = useState(0)
  const [modelsTab, setModelsTab] = useState(0)
  const [spellcheck, setSpellcheck] = useState(null)
  const [voiceConfig, setVoiceConfig] = useState(null)
  // Whether the categorizer is configured, and the saved on/off choice.
  const [namingAvailable, setNamingAvailable] = useState(null)
  const [sessionNaming, setSessionNaming] = useState(true)
  const [namingError, setNamingError] = useState('')
  const [namingSaving, setNamingSaving] = useState(false)
  const namingBusy = useRef(false)
  const briefingBusy = useRef(false)
  const cleanupBusy = useRef(false)
  const [briefingSystemPrompts, setBriefingSystemPrompts] = useState(true)
  const [briefingSettingsLoading, setBriefingSettingsLoading] = useState(true)
  const [briefingSettingsSaving, setBriefingSettingsSaving] = useState(false)
  const [briefingSettingsError, setBriefingSettingsError] = useState('')
  const [cleanSpeechToTextPrompts, setCleanSpeechToTextPrompts] = useState(true)
  const [cleanupSettingsLoading, setCleanupSettingsLoading] = useState(true)
  const [cleanupSettingsSaving, setCleanupSettingsSaving] = useState(false)
  const [cleanupSettingsError, setCleanupSettingsError] = useState('')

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
        setSpellcheck(Boolean(body && body.spellcheck))
        setNamingAvailable(Boolean(body && body.sessionNaming))
      })
      .catch(() => {
        if (!cancelled) {
          setSpellcheck(null)
          setNamingAvailable(null)
        }
      })
    api
      .getUiSettings()
      .then(({ settings }) => {
        if (cancelled) return
        setBriefingSystemPrompts(settings?.briefingSystemPrompts ?? true)
        setCleanSpeechToTextPrompts(settings?.cleanSpeechToTextPrompts ?? true)
        if (!cancelled && settings && typeof settings.sessionNaming === 'boolean') setSessionNaming(settings.sessionNaming)
      })
      .catch((err) => {
        if (!cancelled) {
          setBriefingSettingsError(err.message || String(err))
          setCleanupSettingsError(err.message || String(err))
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBriefingSettingsLoading(false)
          setCleanupSettingsLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const spellcheckLabel = spellcheck == null ? 'Unknown' : spellcheck ? 'On' : 'Off'
  const effectiveTtsMode = getTtsMode({ ttsMode }, voiceConfig)
  const ttsSelection = getTtsSelection({ ttsMode, ttsVoice, ttsSpeakerId }, effectiveTtsMode)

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

  const changeBriefingSystemPrompts = async (next) => {
    if (briefingSettingsLoading || briefingBusy.current) return
    briefingBusy.current = true
    setBriefingSettingsSaving(true)
    setBriefingSettingsError('')
    try {
      const { settings } = await api.setUiSettings({ briefingSystemPrompts: next })
      setBriefingSystemPrompts(settings.briefingSystemPrompts)
    } catch (err) {
      setBriefingSettingsError(err.message || String(err))
    } finally {
      briefingBusy.current = false
      setBriefingSettingsSaving(false)
    }
  }

  const changeCleanSpeechToTextPrompts = async (next) => {
    if (cleanupSettingsLoading || cleanupBusy.current) return
    cleanupBusy.current = true
    setCleanupSettingsSaving(true)
    setCleanupSettingsError('')
    try {
      const { settings } = await api.setUiSettings({ cleanSpeechToTextPrompts: next })
      setCleanSpeechToTextPrompts(settings.cleanSpeechToTextPrompts)
    } catch (err) {
      setCleanupSettingsError(err.message || String(err))
    } finally {
      cleanupBusy.current = false
      setCleanupSettingsSaving(false)
    }
  }

  return (
    <DevScope id={devId} state={{ tab, transcriptFontSize, maxSubagentDepth, ttsSpeed, ttsMode, ttsVoice, ttsSpeakerId, audioAutoSubmit, cleanSpeechToTextPrompts, spellcheck, namingAvailable, sessionNaming, briefingSystemPrompts }}>
      <form className="ui-settings" onSubmit={(event) => event.preventDefault()}>
        <div className="ui-settings__header">
          <h2>Settings</h2>
          <p className="hint">Global settings are saved on disk.</p>
        </div>
        <TabsDisplay index={tab} select={setTab}>
          <TabList>
            <Tab devId="nuw4hjy">General</Tab>
            <Tab devId="ajzjh8e">Hotkeys</Tab>
            <Tab devId="itk95lc">Remotes</Tab>
            <Tab devId="modelsettings">Models</Tab>
          </TabList>
        </TabsDisplay>
        <div className="ui-settings__body">
        {tab === 3 ? <div className="column">
          <TabsDisplay index={modelsTab} select={setModelsTab}>
            <TabList>
              <Tab devId="modeltargets">Modes and nodes</Tab>
              <Tab devId="sessiondefaults">New session defaults</Tab>
            </TabList>
          </TabsDisplay>
          <div hidden={modelsTab !== 0}>
            <ModelSettings key={workspaceId || 'global'} workspaceId={workspaceId} />
          </div>
          <div hidden={modelsTab !== 1}>
            <SessionDefaultsSettings />
          </div>
        </div> : tab === 2 ? <RemoteSettings /> : tab === 1 ? <HotkeySettings devId="wbt9ktk" {...hotkeySettings} /> : <div className="ui-settings__general">
        <DevScope id="p4c8n2s" state={{ spellcheck }}>
          <p className="field ui-settings__card">
            <span className="field__label">Spellcheck</span>
            <span>{spellcheckLabel}</span>
          </p>
        </DevScope>
        <DevScope id="s5k9w3m" state={{ namingAvailable, sessionNaming }}>
          <label className="field ui-settings__card">
            <span className="field__label">Session naming</span>
            <FormToggle
              aria-label="Session naming"
              disabled={!namingAvailable || briefingSettingsLoading || namingSaving}
              field={{ value: sessionNaming, onChange: (event) => changeSessionNaming(event.target.checked) }}
            />
            {namingAvailable === false ? <span className="hint">Categorizer is not running.</span> : null}
          </label>
        </DevScope>
        <label className="field ui-settings__card">
          <span className="field__label">Briefing system prompts</span>
          <FormToggle
            aria-label="Briefing system prompts"
            disabled={briefingSettingsLoading || briefingSettingsSaving}
            field={{ value: briefingSystemPrompts, onChange: (event) => changeBriefingSystemPrompts(event.target.checked) }}
          />
          <span className="hint">Include detailed briefing instructions for format, comparisons, and coverage. Applies to the next requested briefing. Earlier instructions remain in its conversation history.</span>
          {briefingSettingsError ? <span className="hint hint--error" role="alert">{briefingSettingsError}</span> : null}
        </label>
        <label className="field ui-settings__card">
          <span className="field__label">Clean up speech-to-text prompts</span>
          <FormToggle
            aria-label="Clean up speech-to-text prompts"
            disabled={cleanupSettingsLoading || cleanupSettingsSaving}
            field={{ value: cleanSpeechToTextPrompts, onChange: (event) => changeCleanSpeechToTextPrompts(event.target.checked) }}
          />
          <span className="hint">Remove filler words and false starts after transcription. Turn off to keep the original transcript.</span>
          {cleanupSettingsError ? <span className="hint hint--error" role="alert">{cleanupSettingsError}</span> : null}
        </label>
        <label className="field ui-settings__card">
          <span className="field__label">Audio auto-submit</span>
          <FormToggle
            aria-label="Audio auto-submit"
            disabled={audioAutoSubmitSaving}
            field={{ value: audioAutoSubmit, onChange: (event) => onAudioAutoSubmit(event.target.checked) }}
          />
          <span className="hint">Send the prompt, including existing text, after recording finishes transcribing.</span>
        </label>
        <label className="field ui-settings__card">
          <span className="field__label">Text-to-speech speed: {ttsSpeed}×</span>
          <FormRange
            min={0.5}
            max={2}
            step={0.1}
            showValue={false}
            aria-label="Text-to-speech speed"
            aria-valuetext={`${ttsSpeed} times normal speed`}
            field={{ name: 'ttsSpeed', value: ttsSpeed, onChange: (event) => onTtsSpeed(event.target.value) }}
          />
          <span className="hint">Below 1× is slower. Above 1× is faster; try 1.5× for faster speech. Applies to new Harness read-aloud and briefings. Audio already generated keeps its original speed.</span>
        </label>
        <div className="ui-settings__card">
          {voiceConfig?.wavenetAvailable === true && <label className="field">
            <span className="field__label">Text-to-speech: {effectiveTtsMode === 'cloud' ? 'Cloud' : 'Local'}</span>
            <FormToggle
              aria-label="Cloud text-to-speech"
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
            <span className="field__label">Transcript and prompt text size</span>
            <FormRange
              min={MIN_TRANSCRIPT_FONT_SIZE}
              max={MAX_TRANSCRIPT_FONT_SIZE}
              step={1}
              aria-label="Transcript and prompt text size"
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
            <span className="field__label">Maximum subagent depth: {maxSubagentDepth}</span>
            <FormRange
              min={0}
              max={10}
              step={1}
              aria-label="Maximum subagent depth"
              field={{
                name: 'maxSubagentDepth',
                value: maxSubagentDepth,
                onChange: (event) => onMaxSubagentDepth(event.target.value),
              }}
            />
            <span className="hint">Root depth is 0. Limit 0 disables delegation; 1 allows children; 2 lets children delegate once.</span>
          </label>
        </DevScope>
        {namingError ? <p className="hint hint--error" role="alert">{namingError}</p> : null}
        {error ? <p className="hint hint--error" role="alert">{error}</p> : null}
        </div>}
        </div>
      </form>
    </DevScope>
  )
}

export default UiSettingsForm
