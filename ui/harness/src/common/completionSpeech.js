import { randomUUID } from 'component-library'

const clientId = randomUUID()
const audio = new Audio()
let enabled = false

export const completionSpeechClient = () => ({ clientId, audio, enabled })
export const disableCompletionSpeech = () => { enabled = false }

export const enableCompletionSpeech = async () => {
  if (enabled) return clientId
  // Unlock this same audio element in the user's click. Later TTS uses the
  // existing voice service, without microphone access or speech recognition.
  audio.src = 'data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQIAAAAAAA=='
  try {
    await audio.play()
    audio.pause()
    enabled = true
    window.dispatchEvent(new Event('harness:completion-speech-enabled'))
    return clientId
  } catch {
    throw new Error('Audio was blocked. Allow sound for this site, then try again.')
  }
}
