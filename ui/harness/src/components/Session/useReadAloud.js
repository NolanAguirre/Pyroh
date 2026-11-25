import { useMemo, useState } from 'react'
import useSpeech from '../../common/useSpeech'
import { hideRecordedPlanText, questionEvents, transcriptItems, userEvents, withProviderPrompts } from '../Transcript/items'

const useReadAloud = ({ sessionId, events, runs, questions }) => {
  const speech = useSpeech({ resetKey: sessionId })
  const [mode, setMode] = useState('latest')
  const { text, prompt } = useMemo(() => {
    const items = hideRecordedPlanText(withProviderPrompts(transcriptItems([
      ...events,
      ...userEvents(runs),
      ...questionEvents(questions),
    ].sort((a, b) => (a.ts || 0) - (b.ts || 0)))))
    const messages = items.filter((item) => ['text', 'user', 'question_message'].includes(item.type)
      && (!item.recipient || ['all', 'user'].includes(item.recipient))
      && item.channel !== 'analysis')
    const text = messages[messages.length - 1]?.text?.trim() || ''
    const firstUser = messages.find((item) => item.type === 'user' && !item.answer
      && !item.generatedPrompt && item.providerPrompt?.messageType !== 'agent')
    const captured = firstUser?.providerPrompt
    const userSections = captured?.sections?.filter((section) => ['user', 'rewritten'].includes(section.kind))
    const prompt = (captured?.rewrittenText
      ?? (userSections?.length ? userSections.map((section) => section.text).join('') : firstUser?.text)
      ?? '').trim()
    return { text, prompt }
  }, [events, runs, questions])

  const toggle = () => {
    if (!speech.active) setMode('latest')
    return speech.toggle(text)
  }
  const toggleFull = () => {
    if (!speech.active) setMode('full')
    return speech.toggle(prompt && text ? `User prompt.\n\n${prompt}` : '', { nextText: text })
  }

  return { ...speech, toggle, toggleFull, mode, hasText: Boolean(text), hasFullText: Boolean(prompt && text) }
}

export default useReadAloud
