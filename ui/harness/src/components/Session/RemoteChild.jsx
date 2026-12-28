import { useEffect, useState } from 'react'
import { Badge } from 'component-library'
import api from '../../api'
import QuestionCard from '../QuestionCard'
import '../../styles/remote-child.css'

const childStatus = ({ remote, state, reason, done, error }) => {
  const reported = remote.state || state
  const reasons = [reason, remote.reason, state, reported]
  if (reported === 'expired') return ['Failed · expired', 'danger']
  if (reported === 'rejected') return ['Failed · rejected', 'danger']
  if (error || state === 'error') return ['Failed', 'danger']
  if (reasons.includes('content_pending')) return ['Awaiting content', 'warning']
  if (['failed', 'interrupted'].includes(reported)) return ['Failed', 'danger']
  if (['cancelled', 'stopped'].includes(reported)) return ['Cancelled', 'neutral']
  if (done || ['completed', 'finished', 'done'].includes(reported)) return ['Done', 'success']
  if (remote.pending?.includes('stop') || reasons.includes('stop_pending')) return ['Stop pending', 'warning']
  if (['accepted', 'queued'].includes(reported)) return ['Accepted', 'info']
  if (reported === 'waiting') return ['Waiting for input', 'warning']
  if (['executing', 'running', 'applied'].includes(reported)) return ['Executing', 'info']
  if (reported === 'pending') return ['Pending', 'info']
  if (reported === 'peer_offline') return ['Peer offline', 'warning']
  return ['Unknown', 'neutral']
}

const age = (now, since) => {
  const seconds = Math.max(0, Math.floor((now - since) / 1000))
  if (seconds < 60) return seconds + 's ago'
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago'
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago'
  return Math.floor(seconds / 86400) + 'd ago'
}

const StateAge = ({ remote, contact, done }) => {
  const [now, setNow] = useState(Date.now)
  const { freshAt, shadowUpdatedAt } = remote

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(timer)
  }, [])

  return (
    <span className="remote-child__age">
      {freshAt != null ? 'Owner update ' + age(now, freshAt)
        : shadowUpdatedAt != null ? 'Shadow updated ' + age(now, shadowUpdatedAt) : 'State age unknown'}
      {!done && <span>{!contact ? 'Contact unknown' : contact.lastContactAt == null ? 'No peer contact yet' : 'Last contact ' + age(now, contact.lastContactAt)}</span>}
    </span>
  )
}

export const RemoteChildStatus = ({ child, contacts }) => {
  const { remote, done } = child
  const [label, variant] = childStatus(child)
  const contact = contacts?.find(item => item.peerId === remote.peerId)
  const offline = [contact?.reason, remote.reason, child.reason, child.state, remote.state].includes('peer_offline')
  return (
    <div className="column remote-child">
      <div className="row remote-child__badges">
        <Badge size="small" variant={variant} title={remote.peerId}>{remote.alias || remote.peerId} · {label}</Badge>
        {offline && label !== 'Peer offline' && <Badge size="small" variant="warning">Peer offline</Badge>}
      </div>
      {remote.alias && <span className="remote-child__peer">{remote.peerId}</span>}
      <StateAge remote={remote} contact={contact} done={done} />
    </div>
  )
}

// Mirrored text is untrusted. Keep paths, bearer values and peer credentials
// out of the card, its speech source and the option labels used by DevScope.
const safeText = value => value
  .replace(/\bBearer\s+\S+|[0-9a-f]{64}/gi, '[hidden]')
  .replace(/(?:[a-z]:|~|\.{1,2})?[\\/][^\s]+/gi, '[path hidden]')

const MirroredQuestion = ({ sessionId, label, question, readAloud, onDisabled }) => {
  const [notice, setNotice] = useState('')
  if (question.secret !== false) return <p className="hint">{label} · Secret question pending. Answer on the owning peer.</p>
  if (notice) return <p className="hint" role="status">{label} · {notice}</p>

  const options = question.options || []
  if (options.some(option => safeText(option) !== option)) return <p className="hint">{label} · Private options hidden. Answer on the owning peer.</p>
  const answer = async (_, value) => {
    try {
      const receipt = await api.answerRemoteQuestion(sessionId, question.id, value)
      if (!receipt) return onDisabled()
      if (['rejected', 'expired', 'cancelled'].includes(receipt.outcome)) {
        throw new Error('Answer not accepted.')
      }
      setNotice(receipt.outcome === 'applied' ? 'Answer applied.' : 'Answer submitted. Awaiting the owning peer.')
    } catch (err) {
      if (err.message === 'question_closed') return setNotice('Question closed.')
      if (err.message === 'answer_pending') return setNotice('Answer pending on the owning peer.')
      if (err.message === 'invalid_answer') throw new Error('Choose a valid answer.')
      if (err.status === 413) throw new Error('The answer is too long.')
      throw new Error('Could not submit the answer.')
    }
  }

  const display = {
    id: [sessionId, question.id, question.revision].join(':'),
    question: label + ' · ' + safeText(question.question),
    options,
    allowFreeText: question.allowFreeText,
    // The owner's options-only validator accepts a single option string.
    allowMultiple: question.allowMultiple && question.allowFreeText,
  }
  return <QuestionCard devId="rmq4c2p" question={display} onAnswer={answer} readAloud={readAloud} />
}

export const RemoteChildQuestions = ({ child, label, readAloud, onDisabled }) => {
  const [questions, setQuestions] = useState([])
  const [failed, setFailed] = useState(false)
  const { sessionId, done } = child
  const revisions = child.pendingQuestions?.map(item => item.id + ':' + item.revision).join(',')
  useEffect(() => {
    if (done || !sessionId) return
    let active = true
    let timer
    const refresh = async () => {
      try {
        const result = await api.getRemoteQuestions(sessionId)
        if (!active) return
        if (!result) return onDisabled()
        setQuestions(result.pendingQuestions)
        setFailed(false)
      } catch {
        if (active) setFailed(true)
      }
      if (active) timer = setTimeout(refresh, 5000)
    }
    refresh()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [sessionId, done, revisions, onDisabled])

  if (done || !sessionId || (!failed && !questions.length)) return null
  return (
    <div className="column remote-child__questions">
      {failed && <p className="hint hint--error">{label} · Could not refresh remote questions.</p>}
      {questions.map(question => (
        <MirroredQuestion key={[question.runId, question.id, question.revision].join(':')} question={question}
          sessionId={sessionId} label={label} readAloud={readAloud} onDisabled={onDisabled} />
      ))}
    </div>
  )
}
