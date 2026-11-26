import { useEffect, useRef, useState } from 'react'
import api from './api'

// Global UI settings. Font size and depth changes save after a short pause.
const useTranscriptFontSize = () => {
  const [transcriptFontSize, setTranscriptFontSize] = useState(13)
  const [maxSubagentDepth, setMaxSubagentDepth] = useState(2)
  const [ttsSpeed, setTtsSpeed] = useState(1)
  const [ttsMode, setTtsMode] = useState('local')
  const [ttsVoice, setTtsVoice] = useState('')
  const [ttsSpeakerId, setTtsSpeakerId] = useState('')
  const [ttsSelectionSaving, setTtsSelectionSaving] = useState(false)
  const [audioAutoSubmit, setAudioAutoSubmit] = useState(false)
  const [audioAutoSubmitSaving, setAudioAutoSubmitSaving] = useState(false)
  const [settingsError, setSettingsError] = useState('')
  const transcriptFontTouched = useRef(false)
  const maxSubagentDepthTouched = useRef(false)
  const ttsSpeedTouched = useRef(false)
  const ttsSelectionTouched = useRef(false)
  const ttsSelectionBusy = useRef(false)
  const audioAutoSubmitTouched = useRef(false)
  const fontSaveTimer = useRef(null)
  const depthSaveTimer = useRef(null)

  useEffect(() => {
    let cancelled = false
    api
      .getUiSettings()
      .then(({ settings }) => {
        if (cancelled || !settings) return
        if (!transcriptFontTouched.current && Number.isInteger(settings.transcriptFontSize)) {
          setTranscriptFontSize(settings.transcriptFontSize)
        }
        if (!maxSubagentDepthTouched.current && Number.isInteger(settings.maxSubagentDepth)
          && settings.maxSubagentDepth >= 0 && settings.maxSubagentDepth <= 10) {
          setMaxSubagentDepth(settings.maxSubagentDepth)
        }
        if (!audioAutoSubmitTouched.current && typeof settings.audioAutoSubmit === 'boolean') {
          setAudioAutoSubmit(settings.audioAutoSubmit)
        }
        if (!ttsSpeedTouched.current && Number.isFinite(settings.ttsSpeed)
          && settings.ttsSpeed >= 0.5 && settings.ttsSpeed <= 2) {
          setTtsSpeed(settings.ttsSpeed)
        }
        if (!ttsSelectionTouched.current) {
          setTtsMode(settings.ttsMode === 'cloud' ? 'cloud' : 'local')
          setTtsVoice(typeof settings.ttsVoice === 'string' ? settings.ttsVoice : '')
          setTtsSpeakerId(Number.isSafeInteger(settings.ttsSpeakerId) && settings.ttsSpeakerId >= 0 ? settings.ttsSpeakerId : '')
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
      if (fontSaveTimer.current) clearTimeout(fontSaveTimer.current)
      if (depthSaveTimer.current) clearTimeout(depthSaveTimer.current)
    }
  }, [])

  const changeTranscriptFontSize = (value) => {
    const next = Number(value)
    if (!Number.isInteger(next)) return
    transcriptFontTouched.current = true
    setTranscriptFontSize(next)
    setSettingsError('')
    if (fontSaveTimer.current) clearTimeout(fontSaveTimer.current)
    fontSaveTimer.current = setTimeout(() => {
      api
        .setUiSettings({ transcriptFontSize: next })
        .catch((err) => setSettingsError(err && err.message ? err.message : String(err)))
    }, 300)
  }

  const changeMaxSubagentDepth = (value) => {
    const next = Number(value)
    if (!Number.isInteger(next) || next < 0 || next > 10) return
    maxSubagentDepthTouched.current = true
    setMaxSubagentDepth(next)
    setSettingsError('')
    if (depthSaveTimer.current) clearTimeout(depthSaveTimer.current)
    depthSaveTimer.current = setTimeout(() => {
      api
        .setUiSettings({ maxSubagentDepth: next })
        .catch((err) => setSettingsError(err && err.message ? err.message : String(err)))
    }, 300)
  }

  const changeTtsSpeed = (value) => {
    const next = Number(value)
    if (!Number.isFinite(next) || next < 0.5 || next > 2) return
    ttsSpeedTouched.current = true
    setTtsSpeed(next)
    setSettingsError('')
    api
      .setUiSettings({ ttsSpeed: next })
      .catch((err) => setSettingsError(err && err.message ? err.message : String(err)))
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

  const changeAudioAutoSubmit = async (next) => {
    if (typeof next !== 'boolean' || audioAutoSubmitSaving) return
    const previous = audioAutoSubmit
    audioAutoSubmitTouched.current = true
    setAudioAutoSubmit(next)
    setAudioAutoSubmitSaving(true)
    setSettingsError('')
    try {
      await api.setUiSettings({ audioAutoSubmit: next })
    } catch (err) {
      setAudioAutoSubmit(previous)
      setSettingsError(err && err.message ? err.message : String(err))
    } finally {
      setAudioAutoSubmitSaving(false)
    }
  }

  return { transcriptFontSize, changeTranscriptFontSize, maxSubagentDepth, changeMaxSubagentDepth, ttsSpeed, changeTtsSpeed, ttsMode, changeTtsMode, ttsVoice, ttsSpeakerId, changeTtsSelection, ttsSelectionSaving, audioAutoSubmit, changeAudioAutoSubmit, audioAutoSubmitSaving, settingsError }
}

export default useTranscriptFontSize
