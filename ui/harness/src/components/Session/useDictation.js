import useAudioDictation from '../../common/useAudioDictation'
import api from '../../api'

const useDictation = ({ sessionId, mode, onProgress, onFinal }) => {
  return useAudioDictation({
    scopeKey: sessionId,
    contextKey: mode,
    transcribeAudio: api.transcribeAudio,
    onProgress,
    onFinal,
  })
}

export default useDictation
