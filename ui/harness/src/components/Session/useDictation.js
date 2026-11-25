import { useAudioDictation } from 'component-library'
import api from '../../api'

const useDictation = ({ sessionId, mode, onFinal }) => {
  return useAudioDictation({
    scopeKey: sessionId,
    contextKey: mode,
    transcribeAudio: api.transcribeAudio,
    onFinal,
  })
}

export default useDictation
