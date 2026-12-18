import { randomUUID } from 'component-library'
import { parseInputCommand } from 'prompt-triggers'
import api from '../../api'
import { replyMode } from '../Session/composerDrafts'

const normalize = value => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const label = session => [session.workspaceName, session.name].join(', ')
const names = session => [
  session.name, label(session), session.workspaceName,
  [session.machine, session.workspaceName, session.name].filter(Boolean).join(' '),
].map(normalize)

const option = (input, options) => {
  const text = normalize(input)
  const matches = options.filter(value => normalize(value) === text)
  if (matches.length === 1) return matches[0]
  const number = text.replace(/^(?:option|choice|number|the) /, '').replace(/ (?:option|one)$/, '')
  const index = ['one', 'two', 'three', 'four', 'five'].indexOf(number)
  const ordinal = ['first', 'second', 'third', 'fourth', 'fifth'].indexOf(number)
  return options[/^\d+$/.test(number) ? Number(number) - 1 : Math.max(index, ordinal)]
}

const answerFor = (question, prompt) => {
  if (question.secret || question.kind !== 'question') return null
  const options = question.options || []
  if (question.allowMultiple) {
    if (!question.allowFreeText) return null
    const choices = prompt.split(/,\s*|\s+and\s+/i).map(text => option(text, options))
    return choices.every(Boolean) ? choices : null
  }
  return option(prompt, options) || (question.allowFreeText ? prompt : null)
}

const addressed = /^(?:please\s+)?(?:tell|ask)\s+(.+?)\s+(?:to|that)\s+(.+)$/i

// Bind each utterance to the topic the user heard, before later arrivals can change it.
export const planReply = (text, sessions, topic, selectedId) => {
  const command = normalize(text)
  if (['repeat', 'repeat that', 'say that again'].includes(command)) return topic || { text: 'Nothing to repeat yet.' }
  if (['cancel', 'never mind', 'nevermind', 'skip', 'next'].includes(command)) return { text: 'Okay.' }
  if (/^(?:what s|what is|whats|what else is) (?:still )?running$/.test(command)) {
    const active = sessions.filter(session => session.busy)
    if (!active.length) return { text: 'I see no running sessions.' }
    const extra = active.length > 5 ? ` And ${active.length - 5} more.` : ''
    return { text: `Active sessions. ${active.slice(0, 5).map(label).join('. ')}.${extra}` }
  }
  if (['help', 'what can i say'].includes(command)) {
    return { text: 'Say what’s running, repeat, reply followed by a message, or tell a session name to do something.' }
  }
  if (topic?.confirm && ['confirm', 'yes', 'send it'].includes(command)) return { actions: topic.confirm }
  if (['confirm', 'send it'].includes(command)) return { text: 'There is nothing waiting for confirmation.' }
  if (topic?.confirm) return { text: 'Cancelled. Nothing was sent.' }

  const actions = []
  const parts = text.split(/(?:\s+(?:and|then|and then)|[.,;])\s+(?=(?:please\s+)?(?:tell|ask)\s+)/i)
  for (const part of parts) {
    const match = part.match(addressed)
    let target
    let prompt
    if (match) {
      const name = normalize(match[1])
      const short = name.replace(/^the /, '').replace(/ session$/, '')
      const matches = sessions.filter(session => names(session).some(alias => alias === name || alias === short))
      if (matches.length !== 1) {
        return { text: matches.length
          ? `Several sessions match ${match[1]}. Please repeat with the workspace and session name.`
          : `I couldn't find ${match[1]}. Please repeat with the session name.` }
      }
      target = matches[0]
      prompt = match[2]
    } else {
      if (/^(?:please\s+)?(?:tell|ask)\b/i.test(part)) return { text: 'Say tell, the session name, to, and your message.' }
      const selected = /^(?:send to|reply to) (?:the )?(?:current|selected) session\b[,: ]*/i
      const useSelected = selected.test(part)
      if (!useSelected && /^(?:reply|send|answer) to\b/i.test(part)) return { text: 'Please say tell, the session name, to, and your message.' }
      const id = useSelected ? selectedId : topic?.sessionId || selectedId
      target = sessions.find(session => session.id === id)
      if (!target) return { text: 'Please select a session or say tell, the session name, to, and your message.' }
      if (!useSelected && topic?.sessionId && (topic.questionId || null) !== (target.question?.id || null)) {
        return { text: 'That session’s question changed. Please check it before replying.' }
      }
      prompt = part.replace(selected, '').replace(/^(?:reply|answer|send)\b[,: ]*/i, '')
    }
    prompt = prompt.trim()
    if (!normalize(prompt) || parseInputCommand(prompt)) return { text: 'Please give me a message to send. Use the composer for commands.' }
    if (actions.some(item => item.id === target.id)) return { text: 'Please give one message per session.' }
    const question = target.question
    const answer = question && answerFor(question, prompt)
    if (question && !answer) return { text: `Please answer ${target.name} in the session.` }
    actions.push({ id: target.id, workspaceId: target.workspaceId, name: label(target), prompt, questionId: question?.id, answer })
  }
  // Background chatter cannot submit an unaddressed instruction.
  if (actions.length > 1 || (!addressed.test(text) && !/^(?:send|reply|answer)\b/i.test(text))) {
    const summary = actions.map(action => `${action.name}, ${action.prompt.slice(0, 120)}`).join('. Then ')
    return { text: `Send to ${summary}? Say confirm or cancel.`, confirm: actions }
  }
  return { actions }
}

const prepare = async (action, signal) => {
  const { session, questions } = await api.getSession(action.id, { signal })
  if (session.archived || session.workspaceId !== action.workspaceId || session.internalRole) return null
  const pending = questions.filter(q => !q.inherited && q.status === 'pending')
  if (action.questionId || pending.length) {
    if (pending.length !== 1 || pending[0].id !== action.questionId || pending[0].secret || (pending[0].kind || 'question') !== 'question') return null
    return { ...action, type: 'answer' }
  }
  if (session.workflowPlugin || ['awaiting_input', 'queued', 'subagent', 'preparing'].includes(session.status)) return null
  return { ...action, type: session.status === 'running' ? 'queue' : 'run', mode: replyMode(session) }
}

const send = async (action, follow, signal) => {
  const { id, type, name, prompt, mode, questionId, answer } = action
  try {
    signal.throwIfAborted()
    if (type === 'answer') {
      await api.answerQuestion(id, questionId, answer, { signal })
      return `Answered ${name}.`
    }
    const request = { id: randomUUID(), action: type, prompt, mode, speechToText: true }
    const { submission } = await api.submitPrompt(id, request, { signal })
    follow(action, submission)
    if (submission.status === 'failed') return `Could not send to ${name}.`
    return `${name} received your message.`
  } catch (error) {
    return error.status >= 400 && error.status < 500
      ? `Could not send to ${name}.`
      : `I couldn't confirm delivery to ${name}. Check the session before trying again.`
  }
}

export const dispatchReplies = async (actions, follow, signal) => {
  const prepared = await Promise.all(actions.map(action => prepare(action, signal)))
  if (prepared.some(action => !action)) return { text: 'The session changed or needs manual input. Nothing was sent.' }
  signal.throwIfAborted()
  const messages = await Promise.all(prepared.map(action => send(action, follow, signal)))
  return { text: messages.join(' '), sessionId: actions.length === 1 ? actions[0].id : null }
}
