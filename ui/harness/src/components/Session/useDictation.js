import { useComposerDictation } from '../../common/useAudioDictation'
import { apiFor } from '../../api'

const useDictation = ({ sessionId, mode, onProgress, onFinal }) => {
  return useComposerDictation({
    captureOptions: true,
    scopeKey: sessionId,
    contextKey: mode,
    transcribeAudio: apiFor(sessionId).transcribeAudio,
    onProgress,
    onFinal,
  })
}

export default useDictation
