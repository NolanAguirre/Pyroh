import { useAudioSpeech } from 'component-library'
import api from '../api'

const useSpeech = ({ resetKey, readingStatus = 'Reading…' } = {}) => {
  return useAudioSpeech({ synthesizeSpeech: api.synthesizeSpeech, resetKey, readingStatus })
}

export default useSpeech
