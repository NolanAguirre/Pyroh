import { useEffect, useMemo, useState } from 'react'
import { useConversationActive } from '../../common/conversationContext'
import useSpeech from '../../common/useSpeech'
import { hideRecordedPlanText, transcriptMessages } from '../Transcript/items'
import { captureSpeechSource, promptSpeechSources, speechItemId } from '../Transcript/speechSources'

const useReadAloud = ({ sessionId, events, runs, questions, speechRef }) => {
  const speech = useSpeech({ resetKey: sessionId })
  const conversation = useConversationActive()
  useEffect(() => {
    if (conversation && speech.active) speech.stop()
  }, [conversation, speech.active, speech.stop])
  const [mode, setMode] = useState('latest')
  const { latest, firstUser, text, prompt } = useMemo(() => {
    const items = hideRecordedPlanText(transcriptMessages(events, runs, questions))
    const messages = items.filter((item) => ['text', 'user', 'question_message'].includes(item.type)
      && (!item.recipient || ['all', 'user'].includes(item.recipient))
      && item.channel !== 'analysis')
    const latest = messages[messages.length - 1]
    const text = latest?.text || ''
    const firstUser = messages.find((item) => item.type === 'user' && !item.answer
      && !item.generatedPrompt && item.providerPrompt?.messageType !== 'agent')
    const captured = firstUser?.providerPrompt
    const userSections = captured?.sections?.filter((section) => ['user', 'rewritten'].includes(section.kind))
    const prompt = (captured?.rewrittenText
      ?? (userSections?.length ? userSections.map((section) => section.text).join('') : firstUser?.text)
      ?? '')
    return { latest, firstUser, text, prompt }
  }, [events, runs, questions])

  const latestSources = () => {
    if (!latest) return []
    return latest.type === 'user'
      ? promptSpeechSources(speechRef.current, latest, text)
      : [captureSpeechSource(speechRef.current, speechItemId(latest), text)]
  }

  const toggle = () => {
    if (speech.active) return speech.paused ? speech.resume() : speech.pause()
    setMode('latest')
    return speech.toggle({ sources: latestSources() })
  }
  const toggleFull = () => {
    if (speech.active) return speech.paused ? speech.resume() : speech.pause()
    setMode('full')
    return speech.toggle({ sources: prompt.trim() && text.trim() ? [
      { sourceId: `${sessionId}:prompt-introduction`, text: 'User prompt.' },
      ...promptSpeechSources(speechRef.current, firstUser, prompt, true),
      ...latestSources(),
    ] : [] })
  }

  const readQuestion = (source) => {
    if (speech.active) return
    setMode(source.sourceId)
    return speech.toggle({ sources: [source] })
  }

  return {
    ...speech,
    disabled: conversation,
    toggle,
    toggleFull,
    mode,
    readQuestion,
    isReadingQuestion: id => speech.active && mode === `question:${id}`,
    hasText: !conversation && Boolean(text.trim()),
    hasFullText: !conversation && Boolean(prompt.trim() && text.trim()),
  }
}

export default useReadAloud
