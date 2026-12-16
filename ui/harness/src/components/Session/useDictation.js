import useAudioDictation from '../../common/useAudioDictation'
import { apiFor } from '../../api'

const useDictation = ({ sessionId, mode, onProgress, onFinal }) => {
  return useAudioDictation({
    scopeKey: sessionId,
    contextKey: mode,
    transcribeAudio: apiFor(sessionId).transcribeAudio,
    onProgress,
    onFinal,
  })
}

export default useDictation
