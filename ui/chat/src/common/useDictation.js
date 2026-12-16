import { useCallback } from 'react'
import useAudioDictation from '../../../harness/src/common/useAudioDictation'
import createChatApi from './chatApi.js'
import { matchSpeechCommand } from './speechCommands.js'

const api = createChatApi()

const useDictation = ({ sessionId, mode, onProgress, onFinal, deferRewrite = false, client = api }) => {
  const rewriteTranscript = useCallback((text, options) => matchSpeechCommand(text)
    ? Promise.resolve({ text }) : client.rewriteTranscript(text, options), [client])
  return useAudioDictation({
    scopeKey: sessionId,
    contextKey: mode,
    transcribeAudio: client.transcribeAudio,
    rewriteTranscript: deferRewrite ? undefined : rewriteTranscript,
    onProgress,
    onFinal,
  })
}

export default useDictation
