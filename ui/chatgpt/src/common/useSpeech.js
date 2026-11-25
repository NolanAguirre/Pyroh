import { useAudioSpeech } from 'component-library'
import createChatApi from './chatApi.js'

const api = createChatApi()

const useSpeech = ({ conversationId, accountId, workspaceId, text }) => {
  const speech = useAudioSpeech({
    synthesizeSpeech: api.synthesizeSpeech,
    resetKey: JSON.stringify([conversationId, accountId, workspaceId]),
  })

  return { ...speech, toggle: () => speech.toggle(text), disabled: !speech.active && !text.trim() }
}

export default useSpeech
