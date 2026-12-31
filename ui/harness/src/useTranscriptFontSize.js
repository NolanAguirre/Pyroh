import { useCallback, useEffect, useRef, useState } from 'react'
import { useWorkspaceApi } from './common/workspaceApi'
import { DEFAULT_JOB_LIST_LIMIT, MAX_JOB_LIST_LIMIT } from './common/jobs'

// Enqueue every edit immediately. The API serializes saves across mounted views.
const useTranscriptFontSize = () => {
  const api = useWorkspaceApi()
  const [transcriptFontSize, setTranscriptFontSize] = useState(13)
  const [maxSubagentDepth, setMaxSubagentDepth] = useState(2)
  const [jobListLimit, setJobListLimit] = useState(DEFAULT_JOB_LIST_LIMIT)
  const [ttsSpeed, setTtsSpeed] = useState(1)
  const [ttsMode, setTtsMode] = useState('cloud')
  const [ttsVoice, setTtsVoice] = useState('')
  const [ttsSpeakerId, setTtsSpeakerId] = useState('')
  const [ttsSelectionSaving, setTtsSelectionSaving] = useState(false)
  const [audioAutoSubmit, setAudioAutoSubmit] = useState(false)
  const [audioAutoSubmitSaving, setAudioAutoSubmitSaving] = useState(false)
  const [inPageTools, setInPageTools] = useState(true)
  const [sidebarLayout, setSidebarLayout] = useState(null)
  const [showAiArchiveButton, setShowAiArchiveButton] = useState(null)
  const [aiArchiveButtonSaving, setAiArchiveButtonSaving] = useState(false)
  const [inPageToolsSaving, setInPageToolsSaving] = useState(false)
  const inPageToolsTouched = useRef(false)
  const inPageToolsBusy = useRef(false)
  const [settingsError, setSettingsError] = useState('')
  const transcriptFontTouched = useRef(false)
  const maxSubagentDepthTouched = useRef(false)
  const ttsSpeedTouched = useRef(false)
  const ttsSelectionTouched = useRef(false)
  const ttsSelectionBusy = useRef(false)
  const audioAutoSubmitRevision = useRef(0)
  const settingsRevision = useRef({})
  const audioAutoSubmitBusy = useRef(false)

  useEffect(() => {
    let cancelled = false
    api
      .getUiSettings()
      .then(({ settings }) => {
        if (cancelled) return
        setShowAiArchiveButton(settings?.showAiArchiveButton ?? true)
        if (!settings) return
        setSidebarLayout(settings.sidebarLayout ?? { header: [], more: [] })
        if (!settingsRevision.current.jobListLimit && Number.isInteger(settings.jobListLimit)) {
          setJobListLimit(settings.jobListLimit)
        }
        if (!inPageToolsTouched.current) setInPageTools(settings.inPageTools ?? true)
        if (!transcriptFontTouched.current && Number.isInteger(settings.transcriptFontSize)) {
          setTranscriptFontSize(settings.transcriptFontSize)
        }
        if (!maxSubagentDepthTouched.current && Number.isInteger(settings.maxSubagentDepth)
          && settings.maxSubagentDepth >= 0 && settings.maxSubagentDepth <= 10) {
          setMaxSubagentDepth(settings.maxSubagentDepth)
        }
        if (!audioAutoSubmitRevision.current && typeof settings.audioAutoSubmit === 'boolean') {
          setAudioAutoSubmit(settings.audioAutoSubmit)
        }
        if (!ttsSpeedTouched.current && Number.isFinite(settings.ttsSpeed)
          && settings.ttsSpeed >= 0.5 && settings.ttsSpeed <= 2) {
          setTtsSpeed(settings.ttsSpeed)
        }
        if (!ttsSelectionTouched.current) {
          const hasTtsMode = ['local', 'cloud'].includes(settings.ttsMode)
          setTtsMode(settings.ttsMode === 'local' ? 'local' : 'cloud')
          setTtsVoice(hasTtsMode && typeof settings.ttsVoice === 'string' ? settings.ttsVoice : '')
          setTtsSpeakerId(hasTtsMode && Number.isSafeInteger(settings.ttsSpeakerId) && settings.ttsSpeakerId >= 0 ? settings.ttsSpeakerId : '')
        }
      })
      .catch((err) => {
        if (cancelled) return
        setShowAiArchiveButton(true)
        setSettingsError(err.message || String(err))
      })
    return () => {
      cancelled = true
    }
  }, [])

  const saveSidebarLayout = async next => {
    const { settings } = await api.setUiSettings({ sidebarLayout: next })
    setSidebarLayout(settings.sidebarLayout)
  }

  const changeAiArchiveButton = async next => {
    if (showAiArchiveButton == null || aiArchiveButtonSaving || typeof next !== 'boolean') return
    setShowAiArchiveButton(next)
    setAiArchiveButtonSaving(true)
    setSettingsError('')
    try {
      await api.setUiSettings({ showAiArchiveButton: next })
    } catch (err) {
      setShowAiArchiveButton(showAiArchiveButton)
      setSettingsError(err.message || String(err))
    } finally {
      setAiArchiveButtonSaving(false)
    }
  }

  const changeInPageTools = async (next) => {
    if (typeof next !== 'boolean' || inPageToolsBusy.current) return
    inPageToolsTouched.current = true
    inPageToolsBusy.current = true
    setInPageToolsSaving(true)
    setSettingsError('')
    try {
      const { settings } = await api.setUiSettings({ inPageTools: next })
      setInPageTools(settings.inPageTools ?? true)
    } catch (err) {
      setSettingsError(err.message || String(err))
    } finally {
      inPageToolsBusy.current = false
      setInPageToolsSaving(false)
    }
  }

  const saveSetting = (patch) => {
    const field = Object.keys(patch)[0]
    const revision = (settingsRevision.current[field] || 0) + 1
    settingsRevision.current[field] = revision
    setSettingsError('')
    api.setUiSettings(patch).catch((err) => {
      if (revision === settingsRevision.current[field]) setSettingsError(err.message || String(err))
    })
  }

  const changeTranscriptFontSize = (value) => {
    const next = Number(value)
    if (!Number.isInteger(next) || next < 12 || next > 24) return
    transcriptFontTouched.current = true
    setTranscriptFontSize(next)
    saveSetting({ transcriptFontSize: next })
  }

  const changeJobListLimit = value => {
    const next = Number(value)
    if (!Number.isInteger(next) || next < 1 || next > MAX_JOB_LIST_LIMIT) return
    setJobListLimit(next)
    saveSetting({ jobListLimit: next })
  }

  const changeMaxSubagentDepth = (value) => {
    const next = Number(value)
    if (!Number.isInteger(next) || next < 0 || next > 10) return
    maxSubagentDepthTouched.current = true
    setMaxSubagentDepth(next)
    saveSetting({ maxSubagentDepth: next })
  }

  const changeTtsSpeed = (value) => {
    const next = Number(value)
    if (!Number.isFinite(next) || next < 0.5 || next > 2) return
    ttsSpeedTouched.current = true
    setTtsSpeed(next)
    saveSetting({ ttsSpeed: next })
  }

  const changeTtsSelection = async ({ ttsVoice: voice, ttsSpeakerId: speakerId, ttsMode: mode = ttsMode }) => {
    if (ttsSelectionBusy.current) return
    const previous = { mode: ttsMode, voice: ttsVoice, speakerId: ttsSpeakerId }
    ttsSelectionTouched.current = true
    ttsSelectionBusy.current = true
    setTtsVoice(voice)
    setTtsSpeakerId(speakerId)
    setTtsSelectionSaving(true)
    setSettingsError('')
    try {
      await api.setUiSettings({ ttsMode: mode, ttsVoice: voice, ttsSpeakerId: speakerId })
      setTtsMode(mode)
    } catch (err) {
      setTtsMode(previous.mode)
      setTtsVoice(previous.voice)
      setTtsSpeakerId(previous.speakerId)
      setSettingsError(err && err.message ? err.message : String(err))
    } finally {
      ttsSelectionBusy.current = false
      setTtsSelectionSaving(false)
    }
  }

  const changeTtsMode = async next => {
    if (!['local', 'cloud'].includes(next) || next === ttsMode || ttsSelectionBusy.current) return
    const previous = { mode: ttsMode, voice: ttsVoice, speakerId: ttsSpeakerId }
    ttsSelectionTouched.current = true
    ttsSelectionBusy.current = true
    setTtsSelectionSaving(true)
    setSettingsError('')
    try {
      const { settings } = await api.setUiSettings({ ttsMode: next, ttsVoice: '', ttsSpeakerId: '' })
      setTtsMode(settings.ttsMode)
      setTtsVoice(settings.ttsVoice)
      setTtsSpeakerId(settings.ttsSpeakerId)
    } catch (err) {
      setTtsMode(previous.mode)
      setTtsVoice(previous.voice)
      setTtsSpeakerId(previous.speakerId)
      setSettingsError(err && err.message ? err.message : String(err))
    } finally {
      ttsSelectionBusy.current = false
      setTtsSelectionSaving(false)
    }
  }

  // A chat can stay open while another tab or the inspector changes this setting.
  const refreshAudioAutoSubmit = useCallback(async signal => {
    if (audioAutoSubmitBusy.current) return
    const revision = audioAutoSubmitRevision.current
    try {
      const { settings } = await api.getUiSettings({ signal })
      if (signal.aborted || revision !== audioAutoSubmitRevision.current || typeof settings?.audioAutoSubmit !== 'boolean') return
      audioAutoSubmitRevision.current += 1
      setAudioAutoSubmit(settings.audioAutoSubmit)
    } catch {
      // Keep the last known preference if the settings service is unreachable.
    }
  }, [api])

  const changeAudioAutoSubmit = async (next) => {
    if (typeof next !== 'boolean' || audioAutoSubmitBusy.current) return
    const previous = audioAutoSubmit
    audioAutoSubmitRevision.current += 1
    audioAutoSubmitBusy.current = true
    setAudioAutoSubmit(next)
    setAudioAutoSubmitSaving(true)
    setSettingsError('')
    try {
      await api.setUiSettings({ audioAutoSubmit: next })
    } catch (err) {
      setAudioAutoSubmit(previous)
      setSettingsError(err && err.message ? err.message : String(err))
    } finally {
      audioAutoSubmitBusy.current = false
      setAudioAutoSubmitSaving(false)
    }
  }

  const toolSettings = {
    jobListLimit, onJobListLimit: changeJobListLimit,
    inPageTools, onInPageTools: changeInPageTools, inPageToolsSaving,
    sidebarLayout, saveSidebarLayout,
    showAiArchiveButton, onShowAiArchiveButton: changeAiArchiveButton, aiArchiveButtonSaving,
  }
  return { toolSettings, transcriptFontSize, changeTranscriptFontSize, maxSubagentDepth, changeMaxSubagentDepth, ttsSpeed, changeTtsSpeed, ttsMode, changeTtsMode, ttsVoice, ttsSpeakerId, changeTtsSelection, ttsSelectionSaving, audioAutoSubmit, refreshAudioAutoSubmit, changeAudioAutoSubmit, audioAutoSubmitSaving, settingsError }
}

export default useTranscriptFontSize
