import { useEffect, useId, useRef, useState } from 'react'
import { Button, DevScope, FormRange, FormSearch, FormToggle } from 'component-library'
import { useWorkspaceApi } from '../common/workspaceApi'
import { uiSettingsLabels } from '../common/uiSettingsLabels'
import { MAX_JOB_LIST_LIMIT } from '../common/jobs'
import TtsVoiceSettings from '../common/TtsVoiceSettings'
import { getTtsMode, getTtsSelection } from '../common/ttsMode'
import WavenetSettings from './WavenetSettings'
import PushNotificationSettings from './PushNotificationSettings'
import { usePromptGroupingStore, usePromptGrouping } from '../common/promptGrouping'

const MIN_TRANSCRIPT_FONT_SIZE = 12
const MAX_TRANSCRIPT_FONT_SIZE = 24

const ToggleSettingRow = ({
  devId,
  devState,
  label,
  ariaLabel = label,
  badge,
  badgeTone = 'neutral',
  hint,
  statusHint,
  error,
  disabled,
  checked,
  onChange,
}) => {
  return (
    <DevScope id={devId} state={devState}>
      <label className={`general-settings__row general-settings__row--toggle row${disabled ? ' general-settings__row--disabled' : ''}`}>
        <span className="general-settings__copy column">
          <span className="general-settings__title-row row">
            <span className="general-settings__label">{label}</span>
            {badge && <span className={`general-settings__badge general-settings__badge--${badgeTone}`}>{badge}</span>}
          </span>
          {hint && <span className="hint">{hint}</span>}
          {statusHint && <span className="hint hint--warn">{statusHint}</span>}
          {error && <span className="hint hint--error" role="alert">{error}</span>}
        </span>
        <span className="general-settings__control">
          <DevScope id="aehjrcw" state={{ setting: devId, checked, disabled: Boolean(disabled) }}>
            <FormToggle
              aria-label={ariaLabel}
              disabled={disabled}
              field={{ value: checked, onChange: event => onChange(event.target.checked) }}
            />
          </DevScope>
        </span>
      </label>
    </DevScope>
  )
}

const RangeSettingRow = ({
  devId,
  devState,
  label,
  badge,
  hint,
  name,
  value,
  min,
  max,
  step,
  showValue = true,
  valueText,
  onChange,
}) => {
  const inputId = `${useId()}-${name}`
  return (
    <DevScope id={devId} state={devState}>
      <div className="general-settings__row general-settings__row--range row">
        <div className="general-settings__copy column">
          <div className="general-settings__title-row row">
            <label className="general-settings__label" htmlFor={inputId}>{label}</label>
            {badge != null && <span className="general-settings__badge general-settings__badge--neutral">{badge}</span>}
          </div>
          {hint && <span className="hint">{hint}</span>}
        </div>
        <div className="general-settings__control general-settings__control--range">
          <DevScope id="clctmd8" state={{ name, value }}>
            <FormRange
              min={min}
              max={max}
              step={step}
              showValue={showValue}
              aria-label={label}
              aria-valuetext={valueText}
              field={{ name: inputId, value, onChange: event => onChange(event.target.value) }}
            />
          </DevScope>
        </div>
      </div>
    </DevScope>
  )
}

const UiSettingsForm = ({
  devId,
  transcriptFontSize,
  onTranscriptFontSize,
  maxSubagentDepth,
  onMaxSubagentDepth,
  ttsSpeed = 1,
  onTtsSpeed,
  ttsMode = 'cloud',
  onTtsMode,
  ttsVoice = '',
  ttsSpeakerId = '',
  onTtsSelection,
  ttsSelectionSaving,
  audioAutoSubmit = false,
  onAudioAutoSubmit,
  audioAutoSubmitSaving,
  toolSettings,
  error,
}) => {
  const api = useWorkspaceApi()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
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
      .then(body => {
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
      .catch(err => {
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

  const changeSpellcheck = async next => {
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

  const changeSessionNaming = async next => {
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

  const changeGroupIncludedPrompts = async next => {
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

  const sections = [
    {
      id: 'appearance',
      navLabel: 'Appearance',
      title: 'Appearance & layout',
      description: 'Text sizing and how workspace tools open beside chat.',
      items: [
        {
          id: 'transcript-font-size',
          searchText: `${uiSettingsLabels.transcriptFontSize} appearance display font text size readability`,
          content: (
            <RangeSettingRow
              devId="d8w1j4r"
              devState={{ transcriptFontSize }}
              label={uiSettingsLabels.transcriptFontSize}
              hint="Adjusts text size across session transcripts and the prompt box."
              name="transcriptFontSize"
              value={transcriptFontSize}
              min={MIN_TRANSCRIPT_FONT_SIZE}
              max={MAX_TRANSCRIPT_FONT_SIZE}
              step={1}
              onChange={onTranscriptFontSize}
            />
          ),
        },
        ...(toolSettings ? [{
          id: 'in-page-tools',
          searchText: `${uiSettingsLabels.inPageTools} sidebar layout terminal editor git split full page`,
          content: (
            <ToggleSettingRow
              devId="w5t3zml"
              devState={{ inPageTools: toolSettings.inPageTools }}
              label={uiSettingsLabels.inPageTools}
              hint="Open terminal, editor, and Git beside chat. Turn off to open them as full pages."
              disabled={toolSettings.inPageToolsSaving}
              checked={toolSettings.inPageTools}
              onChange={toolSettings.onInPageTools}
            />
          ),
        }] : []),
      ],
    },
    {
      id: 'sessions',
      navLabel: 'Sessions & agents',
      title: 'Sessions & agents',
      description: 'Session naming, the Jobs panel, AI archiving, subagent delegation depth, and background briefings.',
      error: briefingSettingsError,
      items: [
        {
          id: 'session-naming',
          searchText: `${uiSettingsLabels.sessionNaming} categorizer automatic title rename`,
          content: (
            <ToggleSettingRow
              devId="s5k9w3m"
              devState={{ namingAvailable, sessionNaming }}
              label={uiSettingsLabels.sessionNaming}
              badge={namingAvailable === false ? 'Offline' : null}
              badgeTone="warn"
              hint="Automatically generate titles for sessions as conversations progress."
              statusHint={namingAvailable === false ? 'Categorizer is not running.' : ''}
              error={namingError}
              disabled={!namingAvailable || briefingSettingsLoading || namingSaving}
              checked={sessionNaming}
              onChange={changeSessionNaming}
            />
          ),
        },
        ...(toolSettings ? [{
          id: 'job-list-limit',
          searchText: `${uiSettingsLabels.jobListLimit} sidebar running agents active recent idle count limit maximum`,
          content: (
            <RangeSettingRow
              devId="de3lbb5"
              devState={{ jobListLimit: toolSettings.jobListLimit }}
              label={uiSettingsLabels.jobListLimit}
              hint="Show active agents first, then other non-idle sessions. Recent idle sessions fill any remaining slots."
              name="jobListLimit"
              value={toolSettings.jobListLimit}
              min={1}
              max={MAX_JOB_LIST_LIMIT}
              step={1}
              onChange={toolSettings.onJobListLimit}
            />
          ),
        }, {
          id: 'show-ai-archive-button',
          searchText: `${uiSettingsLabels.showAiArchiveButton} sessions sidebar chats`,
          content: (
            <ToggleSettingRow
              devId="wcis2bk"
              devState={{ showAiArchiveButton: toolSettings.showAiArchiveButton }}
              label={uiSettingsLabels.showAiArchiveButton}
              hint="Show the button for archiving chats with AI in the sessions sidebar."
              disabled={toolSettings.showAiArchiveButton == null || toolSettings.aiArchiveButtonSaving}
              checked={toolSettings.showAiArchiveButton ?? false}
              onChange={toolSettings.onShowAiArchiveButton}
            />
          ),
        }] : []),
        {
          id: 'max-subagent-depth',
          searchText: `${uiSettingsLabels.maxSubagentDepth} delegation child subagents recursion limit`,
          content: (
            <RangeSettingRow
              devId="q6n2s8d"
              devState={{ maxSubagentDepth }}
              label={uiSettingsLabels.maxSubagentDepth}
              hint="Root depth is 0. Limit 0 disables delegation; 1 allows children; 2 lets children delegate once."
              name="maxSubagentDepth"
              value={maxSubagentDepth}
              min={0}
              max={10}
              step={1}
              onChange={onMaxSubagentDepth}
            />
          ),
        },
        {
          id: 'briefing-agents',
          searchText: `${uiSettingsLabels.briefingAgents} summaries memory writes briefs digests background jobs`,
          content: (
            <ToggleSettingRow
              devId="cjtc61u"
              devState={{ briefingAgentsEnabled }}
              label={uiSettingsLabels.briefingAgents}
              hint="Turn off to pause new session summaries, memory writes, briefs, and digests. Running jobs can finish. Saved briefs and memories stay available."
              disabled={briefingAgentsEnabled == null || briefingSettingsSaving}
              checked={briefingAgentsEnabled}
              onChange={next => changeBriefingSetting('briefingAgentsEnabled', next)}
            />
          ),
        },
        {
          id: 'briefing-system-prompts',
          searchText: `${uiSettingsLabels.briefingSystemPrompts} briefing instructions format comparisons coverage`,
          content: (
            <ToggleSettingRow
              devId="frbllx0"
              devState={{ briefingSystemPrompts }}
              label={uiSettingsLabels.briefingSystemPrompts}
              hint="Include detailed briefing instructions for format, comparisons, and coverage. Applies to the next requested briefing. Earlier instructions remain in its conversation history."
              disabled={!briefingAgentsEnabled || briefingSettingsLoading || briefingSettingsSaving}
              checked={briefingSystemPrompts}
              onChange={next => changeBriefingSetting('briefingSystemPrompts', next)}
            />
          ),
        },
      ],
    },
    {
      id: 'prompts',
      navLabel: 'Prompts & input',
      title: 'Prompts & input',
      description: 'Spellcheck, audio transcription submission, and prompt box display.',
      items: [
        {
          id: 'spellcheck',
          searchText: `${uiSettingsLabels.spellcheck} spelling dictionary messages server`,
          content: (
            <ToggleSettingRow
              devId="p4c8n2s"
              devState={{ spellcheckAvailable, spellcheckEnabled }}
              label={uiSettingsLabels.spellcheck}
              badge={spellcheckAvailable === false ? 'Unavailable' : null}
              badgeTone="warn"
              hint="Check spelling in session messages on the server."
              statusHint={spellcheckAvailable === false ? 'Server spellcheck is unavailable.' : ''}
              error={spellcheckError}
              disabled={spellcheckEnabled == null || spellcheckSaving}
              checked={spellcheckEnabled ?? true}
              onChange={changeSpellcheck}
            />
          ),
        },
        {
          id: 'audio-auto-submit',
          searchText: `${uiSettingsLabels.audioAutoSubmit} dictation microphone recording transcribe send`,
          content: (
            <ToggleSettingRow
              devId="lcrzzz5"
              devState={{ audioAutoSubmit }}
              label={uiSettingsLabels.audioAutoSubmit}
              hint="Send the prompt, including existing text, after recording finishes transcribing."
              disabled={audioAutoSubmitSaving}
              checked={audioAutoSubmit}
              onChange={onAudioAutoSubmit}
            />
          ),
        },
        {
          id: 'group-included-prompts',
          searchText: `${uiSettingsLabels.groupIncludedPrompts} instructions added context rewrites drop-down`,
          content: (
            <ToggleSettingRow
              devId="g7p2k4r"
              devState={{ groupIncludedPrompts }}
              label={uiSettingsLabels.groupIncludedPrompts}
              hint="Show harness instructions, added context, and rewrites in one drop-down under your message."
              error={groupingError}
              disabled={groupingSaving}
              checked={groupIncludedPrompts}
              onChange={changeGroupIncludedPrompts}
            />
          ),
        },
        {
          id: 'show-plugin-disabled-prompts',
          searchText: `${uiSettingsLabels.showPluginDisabledPrompts} global workspace plugins prompt box`,
          content: (
            <ToggleSettingRow
              devId="e838my9"
              devState={{ showPluginDisabledPrompts }}
              label={uiSettingsLabels.showPluginDisabledPrompts}
              hint="Show prompts disabled by global or workspace plugins in the prompt box."
              error={promptVisibilityError}
              disabled={showPluginDisabledPrompts == null || promptVisibilitySaving}
              checked={showPluginDisabledPrompts ?? false}
              onChange={changePromptVisibility}
            />
          ),
        },
      ],
    },
    {
      id: 'speech',
      navLabel: 'Speech & voice',
      title: 'Speech & voice',
      description: 'Read-aloud speed, synthesis engine, voices, and pronunciation rules.',
      items: [
        {
          id: 'tts-speed',
          searchText: `${uiSettingsLabels.ttsSpeed} playback rate read-aloud faster slower briefings`,
          content: (
            <RangeSettingRow
              devId="5ak2x0n"
              devState={{ ttsSpeed }}
              label={uiSettingsLabels.ttsSpeed}
              badge={`${ttsSpeed}×`}
              hint="Below 1× is slower. Above 1× is faster; try 1.5× for faster speech. Applies to new Harness read-aloud and briefings. Audio already generated keeps its original speed."
              name="ttsSpeed"
              value={ttsSpeed}
              min={0.5}
              max={2}
              step={0.1}
              showValue={false}
              valueText={`${ttsSpeed} times normal speed`}
              onChange={onTtsSpeed}
            />
          ),
        },
        ...(voiceConfig?.wavenetAvailable === true ? [{
          id: 'tts-cloud',
          searchText: `${uiSettingsLabels.cloudTts} text-to-speech wavenet cloud local speech`,
          content: (
            <ToggleSettingRow
              devId="k4e4an3"
              devState={{ effectiveTtsMode }}
              label="Text-to-speech"
              ariaLabel={uiSettingsLabels.cloudTts}
              badge={effectiveTtsMode === 'cloud' ? 'Cloud' : 'Local'}
              badgeTone={effectiveTtsMode === 'cloud' ? 'active' : 'neutral'}
              hint="Turn on for WaveNet cloud speech. Turn off for local speech."
              disabled={ttsSelectionSaving}
              checked={effectiveTtsMode === 'cloud'}
              onChange={checked => onTtsMode(checked ? 'cloud' : 'local')}
            />
          ),
        }] : []),
        ...(voiceConfig ? [{
          id: 'tts-voice',
          searchText: `${uiSettingsLabels.ttsVoice} ${uiSettingsLabels.narrator} voice speaker narrator`,
          content: (
            <div className="general-settings__row general-settings__row--block general-settings__voice column">
              <TtsVoiceSettings
                devId="uar75hk"
                key={`${ttsMode}:${effectiveTtsMode}`}
                client={api}
                timeoutMs={effectiveTtsMode === 'cloud' ? null : 5000}
                voice={ttsSelection.voice}
                speakerId={ttsSelection.speakerId}
                onChange={patch => onTtsSelection({ ...patch, ttsMode: effectiveTtsMode })}
                disabled={ttsSelectionSaving}
              />
            </div>
          ),
        }] : []),
        ...(voiceConfig && effectiveTtsMode === 'cloud' ? [{
          id: 'tts-wavenet',
          searchText: `${uiSettingsLabels.wavenet} ${uiSettingsLabels.pitch} ${uiSettingsLabels.pronunciation} semitones dictionary phrase say as`,
          content: (
            <div className="general-settings__row general-settings__row--block column">
              <WavenetSettings devId="bg3qz2b" client={api} disabled={ttsSelectionSaving} />
            </div>
          ),
        }] : []),
      ],
    },
    {
      id: 'notifications',
      navLabel: 'Notifications',
      title: 'Notifications',
      description: 'Browser push alerts when background sessions complete.',
      items: [
        {
          id: 'push-notifications',
          searchText: `${uiSettingsLabels.notifications} push alerts browser session task finishes`,
          content: <PushNotificationSettings devId="8h3nzcw" />,
        },
      ],
    },
  ]

  const needle = query.trim().toLowerCase()
  const filteredSections = sections.map(section => {
    const sectionMatches = needle && `${section.title} ${section.description}`.toLowerCase().includes(needle)
    const matchingItems = !needle || sectionMatches
      ? section.items
      : section.items.filter(item => item.searchText.toLowerCase().includes(needle))
    return { ...section, matchingItems }
  })
  const totalMatches = filteredSections.reduce((sum, section) => sum + section.matchingItems.length, 0)
  const visibleSections = filteredSections.filter(section =>
    (category === 'all' || section.id === category) && section.matchingItems.length > 0
  )
  const navItems = [
    { id: 'all', label: 'All settings', count: totalMatches },
    ...filteredSections.map(section => ({ id: section.id, label: section.navLabel, count: section.matchingItems.length })),
  ]

  return (
    <DevScope id={devId} state={{ transcriptFontSize, maxSubagentDepth, ttsSpeed, ttsMode, ttsVoice, ttsSpeakerId, audioAutoSubmit, spellcheckAvailable, spellcheckEnabled, namingAvailable, sessionNaming, briefingSystemPrompts }}>
      <form className="ui-settings general-settings" onSubmit={event => event.preventDefault()}>
        <div className="general-settings__top row">
          <div className="ui-settings__header">
            <h2>General settings</h2>
            <p className="hint">Global settings are saved on disk.</p>
          </div>
          <div className="general-settings__search">
            <DevScope id="msfx4v1" state={{ category, filtering: Boolean(needle) }}>
              <FormSearch
                aria-label="Filter settings"
                placeholder="Filter settings..."
                field={{ value: query, onChange: event => setQuery(event.target.value) }}
              />
            </DevScope>
          </div>
        </div>
        <div className="general-settings__workspace row">
          <nav className="general-settings__nav column" aria-label="Settings categories">
            {navItems.map(item => (
              <DevScope id="9upv202" key={item.id} state={{ id: item.id, active: category === item.id }}>
                <button
                  type="button"
                  className={`general-settings__nav-item row${category === item.id ? ' general-settings__nav-item--active' : ''}`}
                  aria-pressed={category === item.id}
                  onClick={() => setCategory(item.id)}
                >
                  <span className="general-settings__nav-label">{item.label}</span>
                  <span className="general-settings__nav-count">{item.count}</span>
                </button>
              </DevScope>
            ))}
          </nav>
          <div className="ui-settings__body general-settings__content column">
            {(settingsLoadError || error) && (
              <div className="general-settings__alerts column">
                {settingsLoadError && (
                  <DevScope id="bygivss">
                    <p className="hint hint--error" role="alert">{settingsLoadError}</p>
                  </DevScope>
                )}
                {error && (
                  <DevScope id="a4pfgci">
                    <p className="hint hint--error" role="alert">{error}</p>
                  </DevScope>
                )}
              </div>
            )}
            {visibleSections.length > 0 ? visibleSections.map(section => (
              <DevScope id="93p82zi" key={section.id} state={{ id: section.id }}>
                <section className="general-settings__section card-section column" aria-labelledby={`general-settings-${section.id}`}>
                  <div className="general-settings__section-header column">
                    <h3 id={`general-settings-${section.id}`} className="general-settings__section-title">{section.title}</h3>
                    <p className="general-settings__section-desc hint">{section.description}</p>
                  </div>
                  <div className="general-settings__list column">
                    {section.matchingItems.map(item => (
                      <DevScope id="owi51o7" key={item.id} state={{ id: item.id }}>
                        <div className="general-settings__item">
                          {item.content}
                        </div>
                      </DevScope>
                    ))}
                  </div>
                  {section.error && (
                    <DevScope id="7h2o0hh" state={{ id: section.id }}>
                      <p className="general-settings__section-error hint hint--error" role="alert">{section.error}</p>
                    </DevScope>
                  )}
                </section>
              </DevScope>
            )) : (
              <DevScope id="k82xpnb" state={{ category, totalMatches }}>
                <div className="general-settings__empty card-section column">
                  <p className="hint">
                    {category !== 'all' && totalMatches > 0
                      ? 'No matching settings in this category.'
                      : `No settings match "${query.trim()}".`}
                  </p>
                  <div className="general-settings__actions row">
                    {category !== 'all' && totalMatches > 0 ? (
                      <Button devId="rrcyrip" type="button" variant="secondary" size="sm" onClick={() => setCategory('all')}>
                        Show all matches ({totalMatches})
                      </Button>
                    ) : (
                      <Button devId="8ehg3tg" type="button" variant="secondary" size="sm" onClick={() => setQuery('')}>
                        Clear filter
                      </Button>
                    )}
                  </div>
                </div>
              </DevScope>
            )}
          </div>
        </div>
      </form>
    </DevScope>
  )
}

export default UiSettingsForm
