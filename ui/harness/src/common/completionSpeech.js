import { randomUUID } from 'component-library'
import unlockSpeechAudio from '../../../../component-library/src/lib/unlockSpeechAudio'

const clientId = randomUUID()
const audio = new Audio()
let enabled = false

export const completionSpeechClient = () => ({ clientId, audio, enabled })
export const disableCompletionSpeech = () => { enabled = false }

export const enableCompletionSpeech = async () => {
  if (enabled) return clientId
  // Unlock this same audio element in the user's click. Later TTS uses the
  // existing voice service, without microphone access or speech recognition.
  try {
    await unlockSpeechAudio(audio)
    enabled = true
    window.dispatchEvent(new Event('harness:completion-speech-enabled'))
    return clientId
  } catch {
    throw new Error('Audio was blocked. Allow sound for this site, then try again.')
  }
}
