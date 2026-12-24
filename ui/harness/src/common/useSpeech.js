import { useAudioSpeech } from 'component-library'
import { apiFor } from '../api'

const useSpeech = ({ resetKey, readingStatus = 'Reading…' } = {}) => {
  return useAudioSpeech({ synthesizeSpeech: apiFor(resetKey).synthesizeSpeech, resetKey, readingStatus, preferWebAudio: true })
}

export default useSpeech
