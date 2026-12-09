import { useAudioDictation } from 'component-library'
import api from '../../api'

const transcribeAudio = (audio, options) => api.transcribeAudio(audio, { ...options, raw: true })

const useDictation = ({ sessionId, mode, onFinal }) => {
  return useAudioDictation({
    scopeKey: sessionId,
    contextKey: mode,
    transcribeAudio,
    onFinal,
  })
}

export default useDictation
