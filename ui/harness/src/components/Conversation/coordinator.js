import api from '../../api'
import { createConversationAudio } from '../../common/conversationAudio'
import { createConversationFeed } from '../../common/conversationFeed'
import { dispatchReplies, planReply } from './replies'

const priority = { question: 0, failure: 1, completion: 2, brief: 3 }
const TOPIC_MS = 90000
const POLL_MS = 5000

export const createConversation = ({ selected, update, close }) => {
  const controller = new AbortController()
  const { signal } = controller
  const feed = createConversationFeed()
  const receipts = new Map()
  const responses = []
  let announcements = []
  let sessions = []
  let topic = null
  let recording = null
  let pending = 0
  let turns = Promise.resolve()
  let speaking = false
  let ready = false
  let pollTimer
  let pauseTimer

  const show = patch => {
    if (!signal.aborted) update(patch)
  }
  const schedule = ms => {
    clearTimeout(pauseTimer)
    pauseTimer = setTimeout(() => {
      pauseTimer = null
      void play()
    }, ms)
  }
  const play = async () => {
    if (!ready || signal.aborted || recording || speaking || pending || pauseTimer) return
    const message = responses.shift() || announcements.shift()
    if (!message) return
    speaking = true
    const text = message.deferred ? `While you were talking, ${message.text}` : message.text
    let heard = false
    const result = await audio.speak(text, () => {
      heard = true
      topic = { ...message, expires: Date.now() + (message.confirm ? 30000 : TOPIC_MS) }
      show({ message: text })
    })
    speaking = false
    if (signal.aborted) return
    if (result === 'interrupted' && message.kind && (!heard || recording)) {
      announcements.unshift({ ...message, deferred: true })
    }
    if (result === 'failed') return close('Speech playback failed. Check your audio settings.')
    if (recording || pending) return
    if (message.confirm) schedule(15000)
    else if (message.kind) schedule(message.kind === 'question' ? 6000 : 2400)
    else void play()
  }

  const follow = (action, receipt) => {
    if (signal.aborted) return
    if (receipt.status === 'received') {
      receipts.set(receipt.id, { action, since: Date.now() })
      return
    }
    receipts.delete(receipt.id)
    const run = receipt.result?.run
    if (run) feed.watch(run.sessionId || action.id, run.id)
  }

  const checkReceipts = async () => {
    await Promise.all([...receipts].map(async ([id, { action, since }]) => {
      try {
        const receipt = await api.getSubmission(action.id, id, { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) })
        follow(action, receipt)
        if (receipt.status === 'failed') {
          announcements.push({ kind: 'failure', sessionId: action.id, text: `${action.name} couldn't accept your message. Check the session.` })
        }
      } catch {
        // An accepted submission can outlive the connection. Only read its receipt.
      }
      if (receipts.has(id) && Date.now() - since > 60000) {
        receipts.delete(id)
        announcements.push({ kind: 'failure', sessionId: action.id, text: `I couldn't confirm the outcome for ${action.name}.` })
      }
    }))
  }

  const refresh = async () => {
    try {
      const [snapshot] = await Promise.all([feed.read(), checkReceipts()])
      if (signal.aborted) return
      sessions = snapshot.sessions
      show({ warning: snapshot.unavailable.length ? `Some updates unavailable on ${snapshot.unavailable.join(', ')}` : '' })
      for (const event of snapshot.events) {
        const questionId = event.kind === 'question' ? sessions.find(item => item.id === event.sessionId)?.question?.id : null
        announcements.push({ ...event, questionId, deferred: Boolean(recording || pending) })
      }
      announcements = announcements.filter(message => !message.questionId || sessions.some(item =>
        item.id === message.sessionId && item.question?.id === message.questionId))
      announcements.sort((a, b) => priority[a.kind] - priority[b.kind])
      void play()
    } catch {
      show({ warning: 'Could not refresh session updates. Retrying…' })
    } finally {
      if (!signal.aborted) pollTimer = setTimeout(refresh, POLL_MS)
    }
  }

  const respond = async (text, turn) => {
    if (signal.aborted) return
    if (/^(?:turn off conversation(?: mode)?|stop listening)[.!?]*$/i.test(text)) return close()
    if (turn.topic?.confirm && topic === turn.topic) topic = null
    const plan = planReply(text, turn.sessions, turn.topic, turn.selectedId)
    if (turn.topic?.id) announcements = announcements.filter(message => message.id !== turn.topic.id)
    if (!plan.actions) {
      responses.push(plan)
      return
    }
    if (plan.actions.some(item => [...receipts.values()].some(({ action }) => action.id === item.id))) {
      responses.push({ text: 'Still waiting for the last message to be accepted. Please try again shortly.' })
      return
    }
    const result = await dispatchReplies(plan.actions, follow, AbortSignal.any([signal, AbortSignal.timeout(12000)]))
    announcements = announcements.filter(message => !message.questionId || !plan.actions.some(item =>
      item.id === message.sessionId && item.questionId === message.questionId))
    responses.push(result)
  }

  const audio = createConversationAudio({
    onError: close,
    onState: status => show({ status }),
    onStart: () => {
      clearTimeout(pauseTimer)
      pauseTimer = null
      recording = { topic: topic?.expires > Date.now() ? topic : null, selectedId: selected(), sessions }
    },
    onText: text => {
      const turn = recording
      recording = null
      if (!text || !turn) return void play()
      pending++
      show({ message: `You said “${text}”` })
      turns = turns.then(() => respond(text, turn)).catch(() => {
        responses.push({ text: 'I couldn’t reach the session. Please check it before trying again.' })
      }).finally(() => {
        pending--
        void play()
      })
    },
  })

  const start = async () => {
    const startup = audio.start()
    void refresh()
    const { playbackOnly } = await startup
    if (signal.aborted) return
    ready = true
    responses.unshift({ text: playbackOnly
      ? 'Spoken updates are on. For microphone access, open Harness on HTTPS or localhost.'
      : 'Conversation is on. I’m listening. Say help for voice commands.' })
    void play()
  }
  const stop = () => {
    controller.abort()
    clearTimeout(pollTimer)
    clearTimeout(pauseTimer)
    feed.stop()
    audio.stop()
  }
  return { start, stop }
}
