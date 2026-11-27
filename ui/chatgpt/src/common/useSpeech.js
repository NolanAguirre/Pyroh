import { createSpeechSource, useAudioSpeech } from 'component-library'
import createChatApi from './chatApi.js'

const api = createChatApi()

export const messageSpeechId = (conversationId, messageId) => JSON.stringify(['chatgpt', conversationId, messageId])

const useSpeech = ({ conversationId, accountId, workspaceId, message, speechRef }) => {
  const text = message?.content || ''
  const speech = useAudioSpeech({
    synthesizeSpeech: api.synthesizeSpeech,
    resetKey: JSON.stringify([conversationId, accountId, workspaceId]),
  })

  const toggle = () => {
    if (speech.active) return speech.paused ? speech.resume() : speech.pause()
    const sourceId = messageSpeechId(conversationId, message?.id)
    const element = [...(speechRef.current?.querySelectorAll('[data-speech-source-id]') || [])]
      .find((node) => node.dataset.speechSourceId === sourceId)
    const captured = element ? createSpeechSource(element, sourceId) : null
    const source = captured?.text?.trim() ? captured : { sourceId, text }
    return speech.toggle({ sources: text.trim() ? [source] : [] })
  }

  return { ...speech, toggle, disabled: !speech.active && !text.trim() }
}

export default useSpeech
