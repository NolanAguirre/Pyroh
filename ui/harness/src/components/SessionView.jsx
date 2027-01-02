import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AudioDictationRecovery, Button, DevScope, IconButton, ImageAttachments, Popup, SplitPane, randomUUID, useMediaQuery, useSubmitShortcut } from 'component-library'
import { INPUT_COMMANDS, parseInputCommand } from 'prompt-triggers'
import PromptInput from '../common/PromptInput'
import { allowsChatDictation, formatHotkey, hotkeyBlocked, matchesHotkey } from '../hotkeys'
import CompletionNotification from './Session/CompletionNotification'
import useSessionEvents from '../useSessionEvents'
import { COMPACT_QUERY } from '../useAppViewport'
import api from '../api'
import Transcript from './Transcript'
import NewSessionForm from './NewSessionForm'
import QuestionCard from './QuestionCard'
import { Icon, ICONS } from './Session/icons'
import { readDrafts, replyMode, loadComposer, saveComposer } from './Session/composerDrafts'
import usePromptSubmission, { loadPromptSubmission } from './Session/usePromptSubmission'
import useSessionImages from './Session/useSessionImages'
import useDictation from './Session/useDictation'
import useReadAloud from './Session/useReadAloud'
import SessionImagePreviews from './Session/SessionImagePreviews'
import NewChatTarget from './Session/NewChatTarget'
import useWorkflowTarget from './Session/useWorkflowTarget'
import ModeToggle from './Session/ModeToggle'
import RunAfterControl, { eligibleRunAfterSessions } from './Session/RunAfterControl'
import { runAfterTitle } from './Session/runAfter'
import SessionHeader from './Session/SessionHeader'
import SessionInspector from './Session/SessionInspector'
import { linkedSession } from './RunAnalytics/sessionLink'
import ChildRuns from './Session/ChildRuns'
import PreparedTerminals from './Session/PreparedTerminals'
import useTerminalJump, { TerminalIndexContext } from './Session/useTerminalJump'
import { urlWithSelection } from '../appUrl'
import MODE_PANELS from './Session/modePanels'
import { composerModes } from '../common/modeSurfaces'
import { providerLabel, providerModeError, supportsNativeFork } from '../common/providers'

// Shown until the registry loads.
const FALLBACK_MODES = [{
  id: 'agent',
  label: 'Execute',
  scope: 'builtin',
  kind: 'turn',
  hint: '',
  sendLabel: 'Send',
  placeholder: 'Ask the agent to do something (⌘↵ to send)…',
}]

const COMPACT_SPLIT = { defaultSize: 144, minSize: 112, maxSize: 320, storageKey: 'harness.composer.height.compact' }
const DESKTOP_SPLIT = { defaultSize: 420, minSize: 200, maxSize: 900, storageKey: 'harness.composer.height' }
const forkRetryStorageKey = (sessionId) => `harness.forkRetry.${sessionId}`
const loadForkRetry = (sessionId) => {
  try {
    const saved = JSON.parse(sessionStorage.getItem(forkRetryStorageKey(sessionId)) || 'null')
    return typeof saved?.key === 'string' && typeof saved?.prompt === 'string' ? saved : null
  } catch {
    return null
  }
}
const saveForkRetry = (sessionId, retry) => {
  try {
    if (retry) sessionStorage.setItem(forkRetryStorageKey(sessionId), JSON.stringify(retry))
    else sessionStorage.removeItem(forkRetryStorageKey(sessionId))
  } catch {
    // Keep the in-memory key when browser storage is unavailable.
  }
}

// SessionView remounts per session, so transcript scroll lives outside the component.
const sessionScroll = new Map()
const SCROLL_BOTTOM_SLACK = 32
const readSessionScroll = (node) => {
  const max = node.scrollHeight - node.clientHeight
  const top = node.scrollTop
  return { top, pinned: max - top <= SCROLL_BOTTOM_SLACK }
}

const SessionView = props => {
  const { devId, sessionId, initialSession } = props
  const feed = useSessionEvents(sessionId)
  // The stream sends session details before replaying the transcript. Wait for
  // those settings before initializing the composer, unless we just created it.
  const session = feed.session || (initialSession?.sidebarOnly ? null : initialSession)
  if (session) return <SessionContent {...props} session={session} feed={feed} />

  return (
    <DevScope id={devId}>
      <section className="session-view session-view--empty">
        <div className="session-view__empty-wrap" role="status">
          {initialSession?.name && <strong>{initialSession.name}</strong>}
          <p className="hint">{feed.loadError || 'Loading session…'}</p>
        </div>
      </section>
    </DevScope>
  )
}

const SessionContent = ({ devId, sessionId, initialSession, session, feed, providers = [], workspaces = [], sessions = [], modes: registryModes, onChanged, onCreated, onOpenFile, transcriptFontSize, audioAutoSubmit = false, refreshAudioAutoSubmit, dictationHotkey, dictationRef }) => {
  const { events, runs, children, queuedMessages, submissions, questions, pendingQuestions, answerQuestion, connected } = feed
  const parentWorkspaceId = session?.parentWorkspaceId || initialSession?.parentWorkspaceId || session?.workspaceId
  const compact = useMediaQuery(COMPACT_QUERY)
  const split = compact ? COMPACT_SPLIT : DESKTOP_SPLIT
  const [optionsOpen, setOptionsOpen] = useState(false)
  const optionsRef = useRef(null)
  const toggleRef = useRef(null)
  const defaultMode = replyMode(session)
  const [savedSubmission] = useState(() => loadPromptSubmission(sessionId))
  const [mode, setMode] = useState(() => savedSubmission?.context.mode || loadComposer(sessionId, defaultMode).mode)
  const [prompt, setPromptState] = useState(() => savedSubmission?.request.prompt ?? loadComposer(sessionId, defaultMode).prompt)
  const promptRef = useRef(prompt)
  const composerMarked = useRef(false)
  const speechToText = useRef(savedSubmission?.request.speechToText ?? loadComposer(sessionId, defaultMode).speechToText)
  const [initialImages] = useState(() => savedSubmission ? {
    attachments: (savedSubmission.request.images || []).map((image) => ({ key: image.id, name: image.name, image })),
  } : loadComposer(sessionId, defaultMode))
  const attachments = useSessionImages(sessionId, initialImages)
  const promptLocked = useRef(Boolean(savedSubmission))
  const forkRetry = useRef({ sessionId, retry: loadForkRetry(sessionId) })
  const scrollRef = useRef(null)
  const speechRef = useRef(null)
  const savedScroll = useRef(sessionScroll.get(sessionId) || null)
  const scrollRestored = useRef(!savedScroll.current)
  const previousSplit = useRef(split)
  const [spawnMode, setSpawnMode] = useState(savedSubmission?.request.targetMode || 'agent')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [commandNotice, setCommandNotice] = useState('')
  const [link] = useState(() => linkedSession(sessionId))
  const [linkedTurn, setLinkedTurn] = useState(link?.turn)
  const [sideOpen, setSideOpen] = useState(Boolean(link && !link.turn))
  const [spawnProvider, setSpawnProvider] = useState(session?.provider || '')
  const [spawnModel, setSpawnModel] = useState(session?.model || '')
  const [filter, setFilter] = useState(null)
  const [runAfterOn, setRunAfterOn] = useState(false)
  const [runAfterSessionId, setRunAfterSessionId] = useState('')
  const [runsKnown, setRunsKnown] = useState(false)
  const setPrompt = (value, requireSaved = false) => {
    const next = typeof value === 'function' ? value(promptRef.current) : value
    if (!next) speechToText.current = false
    saveComposer(sessionId, mode, next, defaultMode, attachments.draftItems, attachments.error, speechToText.current, requireSaved)
    promptRef.current = next
    setPromptState(next)
  }

  const appendDictation = text => {
    if (composerBusy || promptLocked.current) throw new Error('The composer is busy.')
    const previous = promptRef.current
    if (!text.trim()) return previous
    const combined = previous && !/\s$/.test(previous) ? `${previous} ${text.trim()}` : `${previous}${text.trim()}`
    speechToText.current = true
    setPrompt(combined, true)
    return combined
  }

  const dictation = useDictation({
    sessionId,
    mode,
    onProgress: appendDictation,
    onFinal: (text, delivery, { autoSubmit = true } = {}) => {
      const combined = appendDictation(text)
      if (combined.trim() && autoSubmit && (delivery || audioAutoSubmit)) submitMessage(delivery || 'send', combined, true)
    },
  })

  useEffect(() => {
    if (!dictation.recording || !refreshAudioAutoSubmit) return
    const controller = new AbortController()
    void refreshAudioAutoSubmit(controller.signal)
    return () => controller.abort()
  }, [dictation.recording, refreshAudioAutoSubmit])

  const changeMode = (next) => {
    if (promptLocked.current || next === mode) return
    dictation.discard()
    setMode(next)
  }

  // The session can load after mount; without a draft, follow its mode.
  useEffect(() => {
    if (!promptLocked.current && !readDrafts()[sessionId]) setMode(defaultMode)
  }, [sessionId, defaultMode])

  useEffect(() => {
    setFilter(null)
    setCommandNotice('')
  }, [sessionId])

  useEffect(() => {
    if (connected) setRunsKnown(true)
  }, [connected])

  useEffect(() => {
    saveComposer(sessionId, mode, prompt, defaultMode, attachments.draftItems, attachments.error, speechToText.current)
  }, [sessionId, mode, prompt, defaultMode, attachments.draftItems, attachments.error])

  // Keep the draft in this tab. Only signal the first edit of an unused chat.
  useEffect(() => {
    if (!prompt || composerMarked.current || session?.composerStarted || session?.status !== 'idle' ||
      session.totals?.tokens?.total !== 0 || runs.length) return
    composerMarked.current = true
    api.markComposerStarted(sessionId).catch(() => { composerMarked.current = false })
  }, [sessionId, session, prompt, runs.length])

  useEffect(() => {
    if (forkRetry.current.sessionId !== sessionId) {
      forkRetry.current = { sessionId, retry: loadForkRetry(sessionId) }
    }
    if (forkRetry.current.retry && forkRetry.current.retry.prompt !== prompt) {
      forkRetry.current.retry = null
      saveForkRetry(sessionId, null)
    }
  }, [sessionId, prompt])

  // Modes mounted elsewhere, such as on Kanban epics, stay out of the toggle
  // unless this session was started in one.
  const offeredModes = useMemo(() => composerModes(registryModes || [], session), [registryModes, session?.mode])
  const modes = offeredModes.length ? offeredModes : FALLBACK_MODES
  const registryActive = modes.find((item) => item.id === mode) || null
  // Sending a sibling mode to a session already in it replies here instead of spawning.
  const replyInPlace = Boolean(registryActive?.newSession) && registryActive.kind !== 'fork'
    && registryActive.interaction !== 'fork' && session?.mode === registryActive.id
  const active = replyInPlace
    ? {
        ...registryActive,
        newSession: false,
        promptOptional: false,
        hint: `Reply in this ${registryActive.label} session, keeping its tools.`,
        sendLabel: 'Send',
        placeholder: 'Reply to the agent (⌘↵ to send)…',
      }
    : registryActive
  const isDecompose = ['workflow', 'decompose'].includes(active?.kind)
  const isNewChat = active?.id === 'new-chat' || active?.interaction === 'continuation' || active?.kind === 'new-chat'
  const isFork = active?.interaction === 'fork' || active?.kind === 'fork'
  // Move chat copies the transcript to a new session on another provider or model.
  const isTransfer = active?.interaction === 'transfer'
  const nativeForkUnavailable = isFork && !supportsNativeFork(session?.provider)
  const modeHint = nativeForkUnavailable
    ? `Native forks are unavailable for ${providerLabel(session.provider)}. Existing fork sessions still accept replies.`
    : isFork ? `${active?.hint || ''} Cache reuse is measured by the provider and is not guaranteed.` : active?.hint
  const workflowTarget = useWorkflowTarget({
    active,
    session,
    providers,
    enabled: !replyInPlace && !isDecompose && !nativeForkUnavailable,
    isFork,
  })
  const picksSpawnTarget = !isDecompose && (workflowTarget.enabled || isNewChat || (Boolean(active?.newSession) && !isFork))

  useEffect(() => {
    setSpawnProvider(session?.provider || '')
    setSpawnModel(session?.model || '')
  }, [sessionId, session?.workspaceId, mode, session?.provider, session?.model])

  // A saved mode that this session no longer offers falls back to the session's mode, then agent.
  // The session's own mode is only offered once the session has loaded, so wait for it.
  const sessionLoaded = Boolean(session)
  useEffect(() => {
    if (promptLocked.current || !sessionLoaded || !offeredModes.length || offeredModes.some((item) => item.id === mode)) return
    setMode(offeredModes.some((item) => item.id === defaultMode) ? defaultMode : 'agent')
  }, [offeredModes, sessionLoaded, mode, defaultMode])

  const status = session?.status || 'idle'
  const queued = status === 'queued'
  const queuedPrompt = useMemo(() => {
    if (!queued || linkedTurn || !session.runAfter) return null
    const dependency = sessions.find(item => item.id === session.runAfter.sessionId)
    const sessionTitle = runAfterTitle(dependency) || session.runAfter.sessionTitle
    return { ...session.runAfter, sessionTitle }
  }, [queued, linkedTurn, session.runAfter, sessions])
  const isBusy = status === 'running' || status === 'awaiting_input'
  const disconnected = status === 'disconnected'
  const specialRun = isDecompose || isNewChat || Boolean(active?.newSession) || workflowTarget.enabled
  const submitted = runs.length > 0 || events.some((event) => event.type === 'user')
  const showRunAfter = runsKnown && !submitted && !queued && !specialRun
  const eligible = useMemo(() => eligibleRunAfterSessions(sessions, sessionId), [sessions, sessionId])
  const dependencyId = runAfterOn && !specialRun
    ? (eligible.find((item) => item.id === runAfterSessionId)?.id || '')
    : ''
  const latestRun = runs[runs.length - 1]
  const hasFailure = Boolean(session?.lastError?.message || latestRun?.error || latestRun?.transcriptError)
  const promptRequired = isFork || !active?.promptOptional
  const spawnsSession = Boolean(active?.newSession)
  const blocksWhileBusy = isFork || isTransfer || isNewChat || !spawnsSession
  // One click from a failed turn moves the chat to the saved Move chat target.
  // When that target is this session's own, the button opens the mode instead.
  const transferMode = modes.find((item) => item.interaction === 'transfer') || null
  const offersTransfer = Boolean(transferMode) && !isBusy && !queued && submitted && Boolean(session?.lastError?.message)
  const transferTarget = useWorkflowTarget({ active: transferMode, session, providers, enabled: offersTransfer })
  const transferTo = transferTarget.error ? null : transferTarget.defaultTarget
  const transferElsewhere = Boolean(transferTo) && (transferTo.provider !== session?.provider
    || (transferTo.model || null) !== (session?.model && session.model !== 'default' ? session.model : null))
  const steering = isBusy && active?.steerable !== false && !spawnsSession && !isNewChat
  const canQueue = submitted && session?.childKind !== 'workflow' && !spawnsSession && !isNewChat && !isFork && !workflowTarget.enabled
    && ['turn', 'plugin'].includes(active?.kind)
  const hasImages = attachments.items.length > 0
  const spawnEntry = providers.find((item) => item.id === spawnProvider)
  const spawnModelId = spawnModel || null
  const spawnTarget = workflowTarget.enabled ? workflowTarget.explicit
    : picksSpawnTarget ? { provider: spawnProvider || session?.provider, model: spawnModelId } : {}
  const spawnBlocked = picksSpawnTarget && (workflowTarget.enabled ? Boolean(workflowTarget.error)
    : Boolean(spawnEntry) && (spawnEntry.implemented === false || spawnEntry.error))
  const runAfterBlocked = showRunAfter && runAfterOn && !dependencyId
  const getComposerState = (value, recording = false) => {
    const inputCommand = parseInputCommand(value)
    const hasContent = Boolean(value.trim()) || hasImages
    const hasSendContent = hasContent || recording
    const imageModeError = hasImages && (inputCommand
      ? 'Commands cannot include images. Remove the images or change the prompt.'
      : isDecompose || active?.kind === 'workflow' || session?.workflowPlugin || session?.childKind === 'workflow'
        ? 'Images are not supported in this workflow. Use an ordinary session or remove the images.'
        : '')
    const imagesBlocked = attachments.blocked || Boolean(imageModeError)
    const queueDisabled = imagesBlocked || Boolean(inputCommand) || !canQueue || queued || !hasContent
    const sendDisabled = imagesBlocked || (!inputCommand && (queued || runAfterBlocked || nativeForkUnavailable || ((isFork || isTransfer) && !submitted) || (steering
      ? !hasSendContent
      : (blocksWhileBusy && isBusy) || (promptRequired && !hasSendContent) || spawnBlocked)))
    return { inputCommand, imageModeError, queueDisabled, sendDisabled }
  }
  const { inputCommand, imageModeError, queueDisabled, sendDisabled } = getComposerState(prompt, dictation.recording)
  const commandEntry = INPUT_COMMANDS.find((item) => item.type === inputCommand?.type)

  useEffect(() => {
    if (!eligible.length) {
      setRunAfterOn(false)
      return
    }
    if (runAfterSessionId && !eligible.some((item) => item.id === runAfterSessionId)) setRunAfterSessionId('')
  }, [eligible, runAfterSessionId])

  const ModePanel = MODE_PANELS[session?.mode] || null
  const inFilter = (item) => (item.phase || 0) === filter.phase && item.step === filter.step
  const shownEvents = linkedTurn ? events.filter(event => event.runId === linkedTurn)
    : ModePanel && filter ? events.filter(inFilter) : events
  const shownRuns = linkedTurn ? runs.filter(run => run.id === linkedTurn)
    : ModePanel && filter ? runs.filter(inFilter) : runs
  const shownQuestions = linkedTurn || (ModePanel && filter)
    ? questions.filter((question) => shownRuns.some((run) => run.id === question.runId))
    : questions
  const readAloud = useReadAloud({ sessionId, events: shownEvents, runs: shownRuns, questions: shownQuestions, speechRef })
  const readingTranscript = readAloud.active && (readAloud.mode === 'latest' || readAloud.mode === 'full'
    || pendingQuestions.some(question => readAloud.isReadingQuestion(question.id)))
  const scrollReady = Boolean(session)

  useEffect(() => {
    if (!compact || !optionsOpen) return
    optionsRef.current?.focus({ preventScroll: true })
    const dismiss = event => {
      if (optionsRef.current?.contains(event.target) || toggleRef.current?.contains(event.target)) return
      // The target dropdown renders its choices in a portal.
      if (event.target.closest('.form-dropdown__menu')) return
      setOptionsOpen(false)
    }
    const escape = event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      setOptionsOpen(false)
      toggleRef.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [compact, optionsOpen])

  useLayoutEffect(() => {
    // SplitPane loads its stored size on mount, so a layout switch replaces both panes.
    if (previousSplit.current !== split) {
      previousSplit.current = split
      savedScroll.current = sessionScroll.get(sessionId)
      scrollRestored.current = !savedScroll.current
      setOptionsOpen(false)
    }
    const node = scrollRef.current
    const saved = savedScroll.current
    if (!node || !saved || scrollRestored.current || readingTranscript) return
    const max = node.scrollHeight - node.clientHeight
    if (saved.pinned) {
      if (!connected) return
      node.scrollTop = max
    } else if (!connected && saved.top > max) {
      return
    } else {
      node.scrollTop = saved.top
    }
    scrollRestored.current = true
  }, [connected, shownEvents, shownRuns, shownQuestions, pendingQuestions.length, children.length, readingTranscript, split, sessionId])

  useEffect(() => {
    const node = scrollRef.current
    if (!node || readingTranscript) return undefined
    const onScroll = () => {
      if (!scrollRestored.current) return
      sessionScroll.set(sessionId, readSessionScroll(node))
    }
    let height = node.clientHeight
    const observer = compact && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      if (height === node.clientHeight) return
      height = node.clientHeight
      if (scrollRestored.current && sessionScroll.get(sessionId)?.pinned) node.scrollTop = node.scrollHeight
    }) : null
    observer?.observe(node)
    node.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      observer?.disconnect()
      if (scrollRestored.current && node.isConnected) sessionScroll.set(sessionId, readSessionScroll(node))
      node.removeEventListener('scroll', onScroll)
    }
  }, [sessionId, scrollReady, readingTranscript, compact])

  const { register, terminals, hrefFor, onJump } = useTerminalJump({ scrollRef, scrollRestored })

  const scrollToBottom = () => {
    const node = scrollRef.current
    if (!node) return
    node.scrollTop = node.scrollHeight
    scrollRestored.current = true
    sessionScroll.set(sessionId, readSessionScroll(node))
  }

  const refresh = () => {
    if (onChanged) onChanged()
  }

  const saveQueuedPrompt = async (text, revision) => {
    await feed.updateRunAfter(text, revision)
    refresh()
  }

  const showAllTurns = () => {
    setFilter(null)
    if (!linkedTurn) return
    setLinkedTurn(null)
    const url = new URL(window.location.href)
    url.hash = ''
    window.history.replaceState(window.history.state, '', url)
  }

  const submission = usePromptSubmission({
    sessionId,
    submissions,
    connected,
    onSuccess: (result, sent) => {
      const { mode: sentMode, defaultMode: sentDefault, isFork: sentFork, isNewChat: sentNewChat, isTransfer: sentTransfer } = sent.context
      const nextMode = sentNewChat ? sent.request.targetMode || 'agent' : sentFork || sentTransfer ? sentDefault : sentMode
      saveComposer(sessionId, nextMode, '', sentDefault)
      promptRef.current = ''
      speechToText.current = false
      setPromptState('')
      setMode(nextMode)
      attachments.clear()
      if (result.checkpoint) {
        setCommandNotice(`Checkpoint “${result.checkpoint.name}” created at ${new Date(result.checkpoint.at).toLocaleString()}. Available in analytics.`)
      }
      if (sentFork) {
        forkRetry.current.retry = null
        saveForkRetry(sessionId, null)
      }
      if (sentNewChat) showAllTurns()
      if (!sentNewChat && result.session && (!sentFork || result.session.id === result.run?.sessionId)) onCreated?.(result.session)
      refresh()
    },
  })
  promptLocked.current = Boolean(submission.pending)
  const composerBusy = busy || Boolean(submission.pending) || submission.requestBusy

  useEffect(() => {
    if (composerBusy) dictation.interrupt()
  }, [composerBusy, dictation.interrupt])

  const submitMessage = (delivery, prompt = promptRef.current, transcribed = false) => {
    if (composerBusy || promptLocked.current) return
    if (!transcribed && dictation.finishForSubmit(delivery)) return
    const { inputCommand, queueDisabled, sendDisabled } = getComposerState(prompt)
    if (delivery === 'queue' ? queueDisabled : sendDisabled) {
      if (transcribed) {
        const action = delivery === 'queue' ? 'queue' : 'send'
        setActionError(`Could not ${action} this message. The transcript is in your draft.`)
      }
      return
    }
    promptLocked.current = true
    dictation.discard()
    setActionError('')
    setCommandNotice('')
    saveComposer(sessionId, mode, prompt, defaultMode, attachments.draftItems, attachments.error, speechToText.current)
    const action = inputCommand ? 'commands' : delivery === 'queue' ? 'queue' : steering ? 'steer' : 'run'
    const request = { action, prompt, mode, speechToText: speechToText.current, ...(attachments.images.length ? { images: attachments.images } : {}) }
    if (action === 'run') {
      if (dependencyId) {
        request.provider = session.provider
        if (session.model) request.model = session.model
        request.runAfterSessionId = dependencyId
      }
      if (picksSpawnTarget) {
        Object.assign(request, spawnTarget)
        if (isNewChat) request.targetMode = spawnMode
      }
      if (isFork) {
        const saved = forkRetry.current.sessionId === sessionId ? forkRetry.current.retry : loadForkRetry(sessionId)
        const imagesKey = attachments.images.map((image) => `${image.sessionId}:${image.id}`).join(',')
        const targetKey = JSON.stringify(spawnTarget)
        const retry = saved?.prompt === prompt && (saved.imagesKey || '') === imagesKey && saved.targetKey === targetKey
          ? saved : { prompt, imagesKey, targetKey, key: randomUUID() }
        forkRetry.current = { sessionId, retry }
        saveForkRetry(sessionId, retry)
        request.forkRetryKey = retry.key
      }
    }
    submission.submit(request, { mode, defaultMode, isFork: action === 'run' && isFork, isNewChat: action === 'run' && isNewChat, isTransfer: action === 'run' && isTransfer })
  }

  const send = () => submitMessage('send')
  const queueMessage = () => submitMessage('queue')
  const toggleDictation = () => {
    if (dictation.recording && audioAutoSubmit) {
      dictation.finishForSubmit('send')
      return
    }
    dictation.toggle()
  }
  const dictationLabel = dictation.recording
    ? audioAutoSubmit ? 'Stop dictation and send' : 'Stop dictation'
    : audioAutoSubmit ? 'Record and send when stopped' : 'Record and save'
  const dictationDisabled = composerBusy || dictation.pending || dictation.recoverable || !dictation.supported
  useImperativeHandle(dictationRef, () => session && !dictationDisabled ? toggleDictation : null, [session, dictationDisabled, toggleDictation])
  useSubmitShortcut(send, { enabled: dictation.recording || dictation.pending })

  useEffect(() => {
    if (!session || !dictationHotkey || dictationDisabled) return
    const onKeyDown = (event) => {
      if (!matchesHotkey(event, dictationHotkey) || hotkeyBlocked(event)) return
      if (!allowsChatDictation(event)) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) toggleDictation()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [session, dictationHotkey, dictationDisabled, toggleDictation])

  const act = (fn) => async () => {
    setBusy(true)
    setActionError('')
    try {
      await fn()
      refresh()
    } catch (err) {
      setActionError(err && err.message ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const renderPlanActions = (plan) => (
    <Popup devId="p3b7k2w" panelClassName="new-session-panel">
      <NewSessionForm
        devId="p8m4x1v"
        providers={providers}
        workspaces={workspaces}
        defaults={{
          workspaceId: session.workspaceId,
          provider: session.provider,
          model: session.model,
          codex: session.codex,
          grok: session.grok,
          claude: session.claude,
        }}
        title="Build Plan"
        submitLabel="Build in new session"
        afterCreate={(created) => api.run(created.id, { prompt: `Implement this: \n${plan}`, mode: 'agent' })}
        onCreated={onCreated}
      />
      <IconButton className="composer__icon-button" icon={<Icon d={ICONS.resume} />} variant="primary" size="sm" devId="p6r2c9t" title="Build plan in new session">
        Build plan in new session
      </IconButton>
    </Popup>
  )

  const moveChat = act(async () => {
    const result = await api.run(sessionId, { mode: transferMode.id, prompt: '' })
    if (result?.session) onCreated?.(result.session)
  })

  const chooseSpawnProvider = (value) => {
    const next = providers.find((item) => item.id === value)
    const models = next?.models || []
    const keepSessionModel = value === session.provider && models.some((entry) => entry.id === session.model)
    setSpawnProvider(value)
    setSpawnModel(keepSessionModel ? session.model : (models[0]?.id || ''))
  }

  const answer = (qid, value) =>
    answerQuestion(qid, value).then(refresh)

  return (
    <DevScope id={devId} state={{ session: sessionId, status, mode, busy, log: session.logPath, events: session.eventsPath }}>
      <section
        className="session-view"
        style={Number.isInteger(transcriptFontSize) ? { '--transcript-font-size': `${transcriptFontSize}px` } : undefined}
      >
        <SessionHeader
          key={sessionId}
          devId="w19oba6"
          session={session}
          status={status}
          isBusy={isBusy}
          disconnected={disconnected}
          busy={busy}
          sideOpen={sideOpen}
          onScrollToBottom={scrollToBottom}
          onPause={act(() => api.pause(sessionId))}
          onResume={act(() => api.resume(sessionId))}
          onStop={act(() => api.stop(sessionId))}
          onToggleSide={() => setSideOpen((prev) => !prev)}
        />

        <SplitPane
          key={split.storageKey}
          className={`session-view__split${compact ? ' session-view__split--compact' : ''}`}
          direction="vertical"
          primary="second"
          {...split}
          devId="hr4m8q6"
        >
        <div className={`session-view__body${sideOpen ? '' : ' session-view__body--side-collapsed'}`}>
          <div className="session-view__main">
            {linkedTurn && (
              <div className="session-view__pinned" data-speech-scroll="">
                <span role="status">
                  {connected && !shownRuns.length && !shownEvents.length ? 'Turn unavailable' : 'Showing turn'} {linkedTurn}
                </span>{' '}
                <Button type="button" variant="secondary" size="sm" onClick={showAllTurns}>Show all turns</Button>
              </div>
            )}
            {children.length > 0 && (
              <div className="session-view__pinned" data-speech-scroll="">
                <ChildRuns devId="dyrp8jw" session={session} runs={runs} children={children} readAloud={readAloud} />
              </div>
            )}
            <PreparedTerminals terminals={terminals} hrefFor={hrefFor} onJump={onJump} />
            <div className="session-view__scroll" data-speech-scroll="" ref={scrollRef}>
            {session.parentSessionId && (
              <p className="hint">
                {session.childKind === 'workflow' && <>{session.name || `Workflow step${session.workflow?.phase ? ` · Phase ${session.workflow.phase}` : ''}${session.workflow?.step ? ` · ${session.workflow.step}` : ''}`} · </>}
                <a href={urlWithSelection(new URL(window.location.href), parentWorkspaceId, session.parentSessionId, null, null, null).href}>
                  {session.childKind === 'compaction' ? 'Summarized for session' : session.childKind === 'fork' ? 'Forked from' : session.childKind === 'workflow' ? 'Parent workflow' : 'Parent session'}{session.parentRunId ? ` · ${session.parentRunId}` : ''}
                  {parentWorkspaceId !== session.workspaceId && ` · ${workspaces.find(item => item.id === parentWorkspaceId)?.name || parentWorkspaceId}`}
                </a>
              </p>
            )}
            {session.fork?.kind === 'transfer' && session.sourceSessionId && (
              <p className="hint">
                <a href={urlWithSelection(new URL(window.location.href), session.workspaceId, session.sourceSessionId, null, null, null).href}>
                  Moved from {[session.fork.sourceProvider, session.fork.sourceModel].filter(Boolean).join(' · ') || 'another chat'}
                </a>
              </p>
            )}
            {ModePanel && !linkedTurn && (
              <ModePanel session={session} runs={runs} events={events} filter={filter} setFilter={setFilter} />
            )}
            {!isBusy && session.lastError?.message && (
              <DevScope id="hr9w2b8">
                <div className="tx tx--error" role="alert">
                  <strong>{disconnected ? 'Network lost, press play to resume:' : 'Session Error:'}</strong> {session.lastError.message}
                  {offersTransfer && (
                    <div className="session-view__error-actions">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={composerBusy}
                        onClick={transferElsewhere ? moveChat : () => changeMode(transferMode.id)}
                        title={transferElsewhere
                          ? 'Copy the whole transcript, with tool calls and results, into a new chat on this model and continue there'
                          : 'Pick another provider and model, then move this chat there'}
                      >
                        {transferElsewhere ? `Move chat to ${transferTarget.defaultLabel}` : 'Move chat to another model…'}
                      </Button>
                    </div>
                  )}
                </div>
              </DevScope>
            )}
            <TerminalIndexContext.Provider value={register}>
              <Transcript
                speechRef={speechRef}
                devId="hr6v0n8"
                events={shownEvents}
                runs={shownRuns}
                questions={shownQuestions}
                renderPlanActions={renderPlanActions}
                fontSize={transcriptFontSize}
                queued={queuedPrompt}
                onSaveQueuedPrompt={saveQueuedPrompt}
                workspaceId={session.workspaceId}
                viewerSessionId={sessionId}
                onOpenFile={['delegation', 'workflow'].includes(session.childKind) ? undefined : onOpenFile}
              />
            </TerminalIndexContext.Provider>

            {pendingQuestions.map((q) => (
              <QuestionCard key={q.id} devId="hr1p9t4" question={q} onAnswer={answer} readAloud={readAloud} />
            ))}
            </div>
          </div>

          <SessionInspector
            childSessions={children}
            sessionId={sessionId}
            session={session}
            runs={runs}
            isBusy={isBusy}
            hasFailure={hasFailure}
            refreshKey={`${status}:${latestRun?.id}:${latestRun?.endedAt}:${events.length}`}
            sideOpen={sideOpen}
            setSideOpen={setSideOpen}
          />
        </div>

        <DevScope id="hr7a5x3" state={{ mode }}>
          <footer className={`composer${isDecompose ? ' composer--decompose' : ''}`}>
            <div
              className="composer__options"
              ref={optionsRef}
              role={compact ? 'group' : undefined}
              aria-label={compact ? 'Composer options' : undefined}
              tabIndex={compact ? -1 : undefined}
              hidden={compact && !optionsOpen}
            >
            {queuedMessages.length > 0 && (
              <DevScope id="xo86vu7" state={{ count: queuedMessages.length }}>
                <div className="composer__queue" aria-label="Queued messages">
                  <p className="hint" role="status">
                    {queuedMessages.length} queued {queuedMessages.length === 1 ? 'message' : 'messages'} · Sent in order after the current turn ends
                  </p>
                  <ol className="composer__queue-list">
                    {queuedMessages.map((message) => (
                      <DevScope key={message.id} id="nu6hv3h" state={{ message: message.id, mode: message.mode }}>
                        <li className="composer__queue-item">
                          <div className="composer__queue-message">
                            <span className="composer__queue-mode">{modes.find((item) => item.id === message.mode)?.label || message.mode}</span>
                            <span className="composer__queue-text">{message.text}</span>
                            <SessionImagePreviews images={message.images} sessionId={sessionId} />
                          </div>
                          <IconButton
                            className="composer__icon-button"
                            icon={<Icon d={ICONS.send} />}
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={act(() => api.sendQueuedMessage(sessionId, message.id))}
                            title="Send immediately, interrupting the current turn if needed"
                            aria-label={`Send queued message now: ${message.text}`}
                            devId="hqu9n3s"
                          >
                            Send now
                          </IconButton>
                          <IconButton
                            className="composer__icon-button"
                            icon={<Icon d={ICONS.remove} />}
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            onClick={act(() => api.removeQueuedMessage(sessionId, message.id))}
                            aria-label={`Remove queued message: ${message.text}`}
                            title="Remove queued message"
                            devId="hqu7r2m"
                          >
                            Remove
                          </IconButton>
                        </li>
                      </DevScope>
                    ))}
                  </ol>
                </div>
              </DevScope>
            )}
            <DevScope id="ki2tma4" state={{ mode }}>
            <div className="composer__toolbar">
              <div className="composer__toolbar-start">
                <ModeToggle modes={modes} mode={mode} onChange={changeMode} disabled={composerBusy} />
                {showRunAfter && (
                  <RunAfterControl
                    sessions={eligible}
                    checked={runAfterOn}
                    sessionId={runAfterSessionId}
                    onChecked={setRunAfterOn}
                    onSession={setRunAfterSessionId}
                    disabled={composerBusy}
                  />
                )}
                {!session.internalRole && <CompletionNotification key={session.id} session={session} />}
              </div>
              <span className="composer__mode-hint">{inputCommand ? commandEntry?.description : modeHint}</span>
            </div>
            </DevScope>
            {isDecompose && <p className="hint">Each step uses its own workflow model setting.</p>}
            {picksSpawnTarget && (
              <NewChatTarget
                key={`${session.workspaceId}:${mode}`}
                providers={workflowTarget.enabled ? workflowTarget.providers : providers}
                provider={workflowTarget.enabled ? workflowTarget.provider : spawnProvider || session.provider}
                model={workflowTarget.enabled ? workflowTarget.model : spawnModel}
                onProvider={workflowTarget.enabled ? workflowTarget.onProvider : chooseSpawnProvider}
                onModel={workflowTarget.enabled ? workflowTarget.onModel : setSpawnModel}
                workflow={workflowTarget}
                modes={isNewChat ? modes.filter(item => !providerModeError(session.provider, item.id)) : undefined}
                targetMode={isNewChat ? spawnMode : undefined}
                onTargetMode={isNewChat ? (next) => {
                  if (next !== spawnMode) dictation.discard()
                  setSpawnMode(next)
                } : undefined}
                disabled={composerBusy}
              />
            )}
            </div>
            <DevScope id="n93iizh" state={{ count: attachments.items.length }}>
            <ImageAttachments
              className="composer__attachments"
              items={attachments.items}
              onFiles={attachments.add}
              onRemove={attachments.remove}
              onRetry={attachments.retry}
              error={attachments.error}
              onError={attachments.setError}
              onDismissError={() => attachments.setError('')}
              disabled={composerBusy}
              showToolbar={false}
            >
            {({ open }) => (
            <DevScope id="rllm4cs">
            <div className="composer__input-wrapper">
              <DevScope id="hr8r3c4">
                <PromptInput
                  className={`composer__input${isDecompose ? ' composer__input--plan' : ''}`}
                  aria-label="Session prompt"
                  autoFocus={false}
                  onFocus={() => setOptionsOpen(false)}
                  sessionId={sessionId}
                  evaluationContext={{ mode, steering,
                    ...(isNewChat ? { targetMode: spawnMode } : spawnTarget),
                  }}
                  evaluationRevision={JSON.stringify([session?.providerAgentId, session?.model, session?.status, session?.promptInclusions])}
                  placeholder={
                    steering
                      ? 'Send to interrupt, or Queue for after this turn (⌘↵ to send)…'
                      : active?.placeholder || 'Prompt…'
                  }
                  value={prompt}
                  readOnly={Boolean(submission.pending)}
                  aria-busy={Boolean(submission.pending)}
                  onChange={(e) => { if (!promptLocked.current) setPrompt(e.target.value) }}
                  onSubmit={send}
                  rows={isDecompose ? 8 : 3}
                  overlay={(
                    <DevScope id="8r01lml">
                    <IconButton
                      type="button"
                      className="composer__attach composer__icon-button"
                      variant="ghost"
                      icon={<Icon d={ICONS.image} />}
                      onClick={open}
                      disabled={composerBusy}
                      title="PNG, JPEG, GIF or WebP · up to 5 images · 10 MiB each · paste or drop here"
                      aria-label="Attach images"
                    >
                      Attach images
                    </IconButton>
                    </DevScope>
                  )}
                />
              </DevScope>
              <DevScope id="g6hc38e" state={{ recording: dictation.recording }}>
              <div className="composer__actions">
                {compact && (
                  <button
                    ref={toggleRef}
                    type="button"
                    className="composer__options-toggle"
                    aria-expanded={optionsOpen}
                    aria-label={`Composer options, ${active?.label || mode}, ${queuedMessages.length} queued`}
                    onClick={() => setOptionsOpen(current => !current)}
                  >
                    <span className="composer__mode-label">{active?.label || mode}</span>
                    {queuedMessages.length > 0 && <span>{queuedMessages.length}</span>}
                    <Icon d={ICONS.chevronDown} />
                  </button>
                )}
                <div className="composer__secondary">
                <IconButton
                  className="composer__icon-button"
                  icon={<Icon d={readAloud.active && readAloud.mode === 'latest' ? readAloud.paused ? ICONS.resume : ICONS.pause : ICONS.read} />}
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={readAloud.active ? readAloud.paused ? readAloud.resume : readAloud.pause : readAloud.toggle}
                  disabled={readAloud.active ? readAloud.mode !== 'latest' : !readAloud.hasText}
                  aria-label={readAloud.active && readAloud.mode === 'latest' ? readAloud.paused ? 'Resume reading the latest message' : 'Pause reading the latest message' : 'Read the latest chat message aloud'}
                  title={readAloud.active && readAloud.mode === 'latest' ? readAloud.paused ? 'Resume reading the latest message' : 'Pause reading the latest message' : 'Read the latest chat message aloud'}
                  devId="hr7p3t9"
                >
                  {readAloud.active && readAloud.mode === 'latest' ? readAloud.paused ? 'Resume reading' : 'Pause reading' : 'Read aloud'}
                </IconButton>
                <IconButton
                  className="composer__icon-button"
                  icon={<Icon d={readAloud.active && readAloud.mode === 'full' ? readAloud.paused ? ICONS.resume : ICONS.pause : ICONS.readFull} />}
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={readAloud.active ? readAloud.paused ? readAloud.resume : readAloud.pause : readAloud.toggleFull}
                  disabled={readAloud.active ? readAloud.mode !== 'full' : !readAloud.hasFullText}
                  aria-label={readAloud.active && readAloud.mode === 'full' ? readAloud.paused ? 'Resume reading the prompt and latest message' : 'Pause reading the prompt and latest message' : 'Read the first user prompt after rewriting, then the latest chat message aloud'}
                  title={readAloud.active && readAloud.mode === 'full' ? readAloud.paused ? 'Resume reading the prompt and latest message' : 'Pause reading the prompt and latest message' : 'Read the first user prompt after rewriting, then the latest chat message aloud'}
                  devId="hr8f4r2"
                >
                  {readAloud.active && readAloud.mode === 'full' ? readAloud.paused ? 'Resume full' : 'Pause full' : 'Read full'}
                </IconButton>
                {readAloud.active && (
                  <IconButton className="composer__icon-button" icon={<Icon d={ICONS.stop} />} type="button" variant="danger" size="sm" onClick={readAloud.stop} aria-label="Stop reading and discard playback" title="Stop reading and discard playback">
                    Stop reading
                  </IconButton>
                )}
                {canQueue && (
                  <IconButton
                    className="composer__icon-button"
                    icon={<Icon d={ICONS.queue} />}
                    variant="secondary"
                    onClick={queueMessage}
                    disabled={composerBusy || queueDisabled}
                    title="Send after the current turn ends, without interrupting"
                    devId="hqu4s8n"
                  >
                    Queue
                  </IconButton>
                )}
                </div>
                <IconButton
                  className="composer__icon-button composer__send"
                  icon={<Icon d={inputCommand ? ICONS.resume : ICONS.send} />}
                  variant="primary"
                  onClick={send}
                  loading={composerBusy}
                  disabled={composerBusy || sendDisabled || submission.requestBusy}
                  title={inputCommand ? commandEntry?.description || commandEntry?.label || 'Run command' : nativeForkUnavailable ? modeHint : steering ? 'Interrupt the current turn and send' : active?.sendLabel || 'Send'}
                  devId="hr2t9h5"
                >
                  {inputCommand ? commandEntry?.label || 'Run command' : steering ? 'Send' : active?.sendLabel || 'Send'}
                </IconButton>
                <IconButton
                  className="composer__icon-button composer__record"
                  icon={(
                    <span className={`composer__mic${dictation.recording ? ' composer__mic--listening' : ''}`}>
                      <Icon d={ICONS.mic} />
                    </span>
                  )}
                  type="button"
                  variant={dictation.recording ? 'danger' : 'primary'}
                  size="sm"
                  onClick={toggleDictation}
                  onPointerDown={dictation.prepareMicrophone}
                  disabled={dictationDisabled}
                  aria-pressed={dictation.recording}
                  devId="hr5v2m8"
                  title={dictationHotkey ? `${dictationLabel} (${formatHotkey(dictationHotkey)})` : dictationLabel}
                  aria-label={dictationLabel}
                  aria-busy={dictation.pending}
                >
                  {dictation.recording ? 'Stop' : 'Record'}
                </IconButton>
              </div>
              </DevScope>
            </div>
            </DevScope>
            )}
            </ImageAttachments>
            </DevScope>
            {imageModeError && (
              <DevScope id="ugie374">
                <p className="composer__error hint hint--error" role="alert">{imageModeError}</p>
              </DevScope>
            )}
            {attachments.items.some((item) => item.status !== 'ready') && (
              <DevScope id="kl6yc8j">
                <p className="hint" role="status">Finish uploading, retry, or remove failed images before sending.</p>
              </DevScope>
            )}
            {submission.pending && (
              <DevScope id="xgkkkr6" state={{ received: Boolean(submission.pending.received) }}>
              <p className="hint" role="status">
                {submission.pending.received ? 'Received. Waiting for acceptance…' : 'Sending…'}
                {!connected ? ' Connection lost; your prompt is saved while we reconnect.' : ''}
              </p>
              </DevScope>
            )}
            {actionError || submission.error ? (
              <DevScope id="zphocdl">
                <p className="composer__error hint hint--error" role="alert">{actionError || submission.error}</p>
              </DevScope>
            ) : null}
            {submission.pending && submission.error && (
              <IconButton className="composer__icon-button" icon={<Icon d={ICONS.retry} />} variant="secondary" size="sm" onClick={submission.retry} disabled={submission.requestBusy} devId="hr8s4r2" title="Retry confirmation">
                Retry confirmation
              </IconButton>
            )}
            {commandNotice ? <p className="hint" role="status">{commandNotice}</p> : null}
            {commandEntry ? <p className="hint">Command: {commandEntry.usage}</p> : null}
            {readAloud.status ? <p className="hint" role="status">{readAloud.status}</p> : null}
            {readAloud.error ? <p className="composer__error hint hint--error" role="alert">Read aloud error: {readAloud.error}</p> : null}
            {(dictation.status || dictation.error) && (
              <DevScope id="7e8z6vm" state={{ error: Boolean(dictation.error) }}>
                {dictation.status ? <p className="hint" role="status">{dictation.status}</p> : null}
                {dictation.error ? <p className="composer__error hint hint--error" role="alert">Dictation error: {dictation.error}</p> : null}
              </DevScope>
            )}
            {dictation.capture}
            <AudioDictationRecovery dictation={dictation} />
          </footer>
        </DevScope>
        </SplitPane>
      </section>
    </DevScope>
  )
}

export default SessionView
