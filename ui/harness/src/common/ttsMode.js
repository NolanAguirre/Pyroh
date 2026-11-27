export const getTtsMode = (settings, config) =>
  settings?.ttsMode !== 'local' && config?.wavenetAvailable === true ? 'cloud' : 'local'

export const getTtsPath = (mode, resource) =>
  `/api/voice/${mode === 'cloud' ? 'wavenet/' : ''}${resource}`

export const getTtsSelection = (settings, mode) => {
  const savedMode = settings?.ttsMode
  if (mode !== savedMode) return { voice: '', speakerId: '' }
  return { voice: settings?.ttsVoice || '', speakerId: settings?.ttsSpeakerId ?? '' }
}

export const getWavenetOptions = (settings, mode) => {
  return mode === 'cloud' ? { pitch: settings?.ttsPitch ?? 0, pronunciationDictionary: settings?.ttsPronunciationDictionary ?? [] } : {}
}
