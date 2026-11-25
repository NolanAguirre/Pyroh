import { useMemo } from 'react'
import useSpeech from '../../common/useSpeech'
import { hideRecordedPlanText, questionEvents, transcriptItems, userEvents, withProviderPrompts } from '../Transcript/items'

const useReadAloud = ({ sessionId, events, runs, questions }) => {
  const speech = useSpeech({ resetKey: sessionId, readingStatus: 'Reading the latest message…' })
  const text = useMemo(() => {
    const items = hideRecordedPlanText(withProviderPrompts(transcriptItems([
      ...events,
      ...userEvents(runs),
      ...questionEvents(questions),
    ].sort((a, b) => (a.ts || 0) - (b.ts || 0)))))
    const messages = items.filter((item) => ['text', 'user', 'question_message'].includes(item.type)
      && (!item.recipient || ['all', 'user'].includes(item.recipient))
      && item.channel !== 'analysis')
    return messages[messages.length - 1]?.text?.trim() || ''
  }, [events, runs, questions])

  const toggle = () => speech.toggle(text)

  return { toggle, active: speech.active, status: speech.status, error: speech.error, hasText: Boolean(text) }
}

export default useReadAloud
