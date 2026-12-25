import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Badge, Button, DevScope, DropdownTypeahead, DropdownTypeaheadMenu, DropdownTypeaheadTrigger, Skeleton } from 'component-library'
import createChatApi, { CHATGPT_FONT_SIZE_EVENT, CHATGPT_AUDIO_AUTO_SUBMIT_EVENT } from '../common/chatApi.js'
import { API_KEY_PROVIDERS, REASONING_EFFORTS, effortForModelChange, getReasoningSelection, modelOptions, modelProvider, settingsPath } from '../common/chatDefaults.js'
import { attachmentType } from '../../../../services/chat/lib/attachmentTypes.js'
import { conversationReference } from '../../../../services/chat/lib/references.js'
import Composer from '../common/Composer.jsx'
import useDictation from '../common/useDictation.js'
import useSpeechSessionCommand from '../common/useSpeechSessionCommand.js'
import useSpeech from '../common/useSpeech.js'
import useAttachments from '../common/useAttachments.js'
import Transcript from '../common/Transcript.jsx'
import { DownloadIcon, PinIcon, RestoreIcon, TrashIcon } from '../common/ConversationIcons.jsx'
import CacheTimer from './CacheTimer.jsx'
import StoryPanel from './StoryPanel.jsx'
import ChatMetrics from './ChatMetrics.jsx'
import ChatSubagents from './ChatSubagents.jsx'
import ContextSpend from './ContextSpend.jsx'
import ForkConversation from './ForkConversation.jsx'
import RenameConversation from '../common/RenameConversation.jsx'
import ReferenceCopy from '../common/ReferenceCopy.jsx'
import WorkspacePicker from './WorkspacePicker.jsx'
import { embedded, pins, blockScope } from '../common/embeddedChat.js'

const api = createChatApi()
const apiProviderNames = Object.values(API_KEY_PROVIDERS).map(provider => provider.name).join(', ')

const LEGACY_COMPOSER_DRAFT_KEY = 'chatgpt-composer-draft'
const composerDraftKey = (workspaceId, conversationId) => `chatgpt-composer-draft:${embedded ? `embedded:${pins.account_id}:` : ''}${workspaceId || '_default'}:${conversationId || 'new'}`

const readComposerDraft = (workspaceId, conversationId) => {
  try {
    const key = composerDraftKey(workspaceId, conversationId)
    const saved = localStorage.getItem(key)
    if (saved) return saved
    if (embedded || conversationId) return ''
    const legacy = localStorage.getItem(LEGACY_COMPOSER_DRAFT_KEY)
    if (!legacy) return ''
    localStorage.setItem(key, legacy)
    localStorage.removeItem(LEGACY_COMPOSER_DRAFT_KEY)
    return legacy
  } catch {
    return ''
  }
}

const writeComposerDraft = (workspaceId, conversationId, value, requireSaved = false) => {
  try {
    const key = composerDraftKey(workspaceId, conversationId)
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch (error) {
    if (requireSaved) throw error
    return
  }
}

const AccountTrigger = ({ accountName, connectionTone, connectionLabel }) => {
  return (
    <summary className="account__trigger row">
      <div className="row account__summary">
        <span className={`account__dot account__dot--${connectionTone}`} aria-hidden="true" />
        <div className="column account__identity">
          <strong className="account__name">{accountName}</strong>
          <span className="account__status">{connectionLabel}</span>
        </div>
      </div>
      <span className="account__manage">Options</span>
    </summary>
  )
}

const AccountOptions = ({
  auth,
  accountId,
  accountName,
  planEnabled,
  connectionTone,
  connectionLabel,
  acting,
  sending,
  loading,
  loginUrl,
  onSelectAccount,
  onStartSignIn,
  onRefreshAuth,
  onSignOut,
}) => {
  return (
    <div className="account__popup-body column">
      <div className="row account__header">
        <div className="column account__identity">
          <span className="account__label">Chat account</span>
          <strong className="account__title">{accountName}</strong>
        </div>
        <Badge variant={connectionTone} size="small">{connectionLabel}</Badge>
      </div>
      {auth?.authenticated && !planEnabled && <p className="chatgpt__hint">Available {apiProviderNames} and Claude models work without a ChatGPT plan. See Settings for setup or sign in again for ChatGPT models.</p>}
      <p className="chatgpt__hint">Accounts and saved chats are shared across devices using this server. No pairing is needed.</p>
      {!auth?.authenticated && <p className="chatgpt__hint">{auth?.account ? 'Reconnect this saved account to use your ChatGPT plan.' : 'Connect a ChatGPT account once to use it on all your devices.'}</p>}
      {auth?.accounts?.length > 0 && (
        <DevScope id="ao528pg" state={{ accountId }}>
          <label className="column account__field">
            <span>Server accounts</span>
            <select value={auth?.account?.id || ''} onChange={event => onSelectAccount(event.target.value)} disabled={acting || sending || loading}>
              <option value="" disabled>Select an account</option>
              {auth.accounts.map(account => <option key={account.id} value={account.id}>{account.label || account.email || account.id}</option>)}
            </select>
          </label>
        </DevScope>
      )}
      {(!auth?.authenticated || !planEnabled) && <Button devId="b6e2uhr" type="button" variant="primary" data-oai-siwc-button="" disabled={acting || sending || !auth} onClick={() => onStartSignIn(auth?.account?.id)}>Continue with ChatGPT</Button>}
      {loginUrl && <DevScope id="xsi3blg"><a className="account__signin-link" href={loginUrl} target="_blank" rel="noreferrer">Open sign-in page</a></DevScope>}
      <div className="row account__actions">
        <Button devId="i79oyzl" type="button" variant="secondary" size="sm" onClick={onRefreshAuth} disabled={acting || sending}>Refresh</Button>
        {auth?.accounts?.length > 0 && <Button devId="8h4ynxs" type="button" variant="ghost" size="sm" onClick={() => onStartSignIn()} disabled={acting || sending}>Add account</Button>}
        {auth?.account && <Button devId="tj073yh" type="button" variant="ghost" size="sm" onClick={onSignOut} disabled={acting || sending}>Sign out on all devices</Button>}
      </div>
    </div>
  )
}

const listPath = (archived, workspaceId) => {
  const query = new URLSearchParams()
  if (archived) query.set('archived', 'true')
  if (workspaceId) query.set('workspace_id', workspaceId)
  return `/conversations${query.size ? `?${query}` : ''}`
}

const formatChatDate = value => {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  if (sameDay) return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

const getChatGroup = value => {
  if (!value) return 'Older'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Older'
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const startOfYesterday = new Date(startOfToday.getTime() - 86400000)
  const startOfWeek = new Date(startOfToday.getTime() - 6 * 86400000)
  const startOfMonth = new Date(startOfToday.getTime() - 29 * 86400000)
  if (date >= startOfToday) return 'Today'
  if (date >= startOfYesterday) return 'Yesterday'
  if (date >= startOfWeek) return 'Previous 7 days'
  if (date >= startOfMonth) return 'Previous 30 days'
  return 'Older'
}

const groupConversations = items => {
  const groups = []
  const byLabel = new Map()
  const sorted = [...items].sort((left, right) => Number(Boolean(right.pinned)) - Number(Boolean(left.pinned))
    || (Date.parse(right.updated_at || right.created_at) || 0) - (Date.parse(left.updated_at || left.created_at) || 0)
    || left.id.localeCompare(right.id))
  for (const chat of sorted) {
    const label = chat.pinned ? 'Pinned' : getChatGroup(chat.updated_at || chat.created_at)
    let group = byLabel.get(label)
    if (!group) {
      group = { label, items: [] }
      byLabel.set(label, group)
      groups.push(group)
    }
    group.items.push(chat)
  }
  return groups
}

const ChatWorkspace = ({ chatSelection, onChatChange, auth, setAuth, modelCatalog, workspaceId, defaultsVersion = 0, onBusy, beforeAccountChange, navigationTarget, onSelectChat }) => {
  const [models, setModels] = useState([])
  const [turnSelections, setTurnSelections] = useState(() => new Map())
  const [defaultsState, setDefaultsState] = useState(null)
  const [defaultsError, setDefaultsError] = useState('')
  const [defaultsReload, setDefaultsReload] = useState(0)
  const [conversations, setConversations] = useState([])
  const [conversation, setConversation] = useState(null)
  const [messages, setMessages] = useState([])
  const [view, setView] = useState('chat')
  const storyDrafts = useRef(new Map())
  const [metrics, setMetrics] = useState(null)
  const [metricsLoading, setMetricsLoading] = useState(false)
  const [metricsError, setMetricsError] = useState('')
  const draftScopeRef = useRef({ workspaceId, conversationId: null })
  const [draft, setDraftState] = useState(() => readComposerDraft(workspaceId, null))
  const draftRef = useRef(draft)
  const speechRef = useRef(null)
  const loadDraft = (conversationId, persist = true) => {
    const id = conversationId || null
    draftScopeRef.current = { workspaceId, conversationId: id }
    const value = readComposerDraft(workspaceId, id)
    draftRef.current = value
    setDraftState(value)
    if (persist) onChatChange?.(id)
  }
  const setDraft = (value, requireSaved = false) => {
    const scope = draftScopeRef.current
    writeComposerDraft(scope.workspaceId, scope.conversationId, value, requireSaved)
    draftRef.current = value
    setDraftState(value)
  }
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [listPollError, setListPollError] = useState('')
  const [unconfirmedTurns, setUnconfirmedTurns] = useState([])
  const [notice, setNotice] = useState('')
  const [loginUrl, setLoginUrl] = useState('')
  const [loading, setLoading] = useState(false)
  const [actingState, setActingState] = useState(false)
  const activity = useRef(false)
  const acting = actingState
  const setActing = value => {
    activity.current = value
    setActingState(value)
  }
  const [submissions, setSubmissions] = useState([])
  const submissionsRef = useRef([])
  const turnVersions = useRef(new Map())
  const readConversation = useCallback(async (id, options = {}) => {
    // Retry a read that raced with enqueue, so an older snapshot cannot unlock a chat.
    let version
    let result
    do {
      version = turnVersions.current.get(id)
      result = await api.get(`/conversations/${encodeURIComponent(id)}`, options)
    } while (!options.signal?.aborted && version !== turnVersions.current.get(id))
    return result
  }, [])
  const newDraft = useRef({})
  const updateSubmissions = update => {
    submissionsRef.current = update(submissionsRef.current)
    setSubmissions(submissionsRef.current)
  }
  const isSending = () => {
    const scope = draftScopeRef.current
    return submissionsRef.current.some(turn => turn.workspaceId === scope.workspaceId && (
      scope.conversationId ? turn.conversationId === scope.conversationId : turn.draft === newDraft.current
    ))
  }
  const sending = submissions.some(turn => turn.workspaceId === workspaceId && (
    conversation ? turn.conversationId === conversation.id : turn.draft === newDraft.current
  ))
  const saveSubmittedDraft = (id, value, expected) => {
    if (readComposerDraft(workspaceId, id) !== expected) return
    writeComposerDraft(workspaceId, id, value)
    const scope = draftScopeRef.current
    if (scope.workspaceId === workspaceId && scope.conversationId === id && draftRef.current === expected) {
      draftRef.current = value
      setDraftState(value)
    }
  }
  const speechCommand = useSpeechSessionCommand({
    disabled: embedded,
    draft,
    scope: composerDraftKey(workspaceId, conversation?.id),
    onSubmitted: text => saveSubmittedDraft(conversation?.id || null, '', text),
  })
  const [filesRequested, setFilesRequested] = useState(true)
  const [welcome, setWelcome] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const [transcriptFontSize, setTranscriptFontSize] = useState(15)
  const transcriptFontTouched = useRef(false)
  const [audioAutoSubmit, setAudioAutoSubmit] = useState(false)
  const audioAutoSubmitTouched = useRef(false)
  const selection = useRef(0)
  const requests = useRef(null)
  const authentication = useRef(0)
  const accountId = auth?.authenticated ? auth.account?.id : null
  const attachments = useAttachments({ accountId, workspaceId, conversationId: conversation?.id, messages })
  const planEnabled = Boolean(auth?.authenticated && auth.account?.plan_enabled)
  const claudeConnected = Boolean(auth?.authenticated && auth.connections?.claude?.connected)
  const defaultsReady = defaultsState?.version === defaultsVersion && defaultsState?.reload === defaultsReload && defaultsState?.models === models && defaultsState?.accountId === accountId && defaultsState?.workspaceId === workspaceId
  const overrides = defaultsReady && defaultsState.overrides
  const hasOverrides = Boolean(overrides?.default_model || overrides?.default_reasoning_effort)
  const defaultModelName = defaultsReady && (models.find(item => item.id === defaultsState.model)?.name || defaultsState.model)
  const defaultEffortName = defaultsReady && (REASONING_EFFORTS.find(item => item.id === defaultsState.reasoningEffort)?.name || defaultsState.reasoningEffort)
  const selectionScope = JSON.stringify([accountId, workspaceId || null])
  const turnSelectionKey = conversation ? `${selectionScope}:${conversation.id}` : newDraft.current
  const turnSelection = turnSelections.get(turnSelectionKey)
  const activeModel = turnSelection?.model ?? conversation?.model ?? (defaultsState?.accountId === accountId && defaultsState?.workspaceId === workspaceId ? defaultsState.model : '')
  const selectedModel = models.find(item => item.id === activeModel)
  const activeModelName = selectedModel?.name || activeModel
  const provider = modelProvider(activeModel, selectedModel)
  const apiKeyProvider = API_KEY_PROVIDERS[provider]
  const modelConnected = Boolean(accountId && selectedModel && (
    apiKeyProvider || (provider === 'claude' ? claudeConnected : planEnabled)
  ))
  const showPlanWelcome = welcome && modelConnected && provider === 'openai'
  const activeReasoningEffort = turnSelection?.reasoningEffort ?? conversation?.reasoning_effort ?? (defaultsReady ? defaultsState.reasoningEffort : 'medium')
  const activeReasoningEffortName = REASONING_EFFORTS.find(item => item.id === activeReasoningEffort)?.name || activeReasoningEffort
  const { reasoningEfforts, effortAvailable } = getReasoningSelection(selectedModel, activeModel, activeReasoningEffort)
  const supportsTools = Boolean(selectedModel) && selectedModel.supports_tools !== false
  const filesEnabled = filesRequested && supportsTools
  const attachmentKinds = selectedModel?.attachment_kinds
  const unsupportedAttachments = attachments.items.some(item => Array.isArray(attachmentKinds) && !attachmentKinds.includes(attachmentType(item.filename)?.kind))
  const connectionHint = apiKeyProvider
    ? `Check ${apiKeyProvider.name} setup in Settings and refresh models, or choose another model.`
    : provider === 'claude'
      ? `Reconnect Claude Code in Settings, then refresh the connection. ${auth?.connections?.claude?.error || ''}`
      : 'Reconnect your ChatGPT plan from account Options, or choose another model.'
  const selectionError = embedded && accountId && !modelConnected
    ? 'Choose an available model or check model connections in Chat and reload.'
    : activeModel && !modelConnected
    ? `Model "${activeModel}" is unavailable. ${connectionHint}`
    : accountId && !models.length && !loading ? `No models are available. Check ${apiProviderNames} or Claude Code in Settings, or reconnect your ChatGPT plan from account Options.`
    : unsupportedAttachments ? 'This model does not support one or more attached files. Remove them or choose another model.'
    : !effortAvailable ? 'This thinking effort is unavailable. Select an effort before sending.' : ''
  const saveTurnSelection = (key, value) => {
    setTurnSelections(current => new Map(current).set(key, value))
  }
  const chooseTurnSettings = value => {
    saveTurnSelection(turnSelectionKey, { model: activeModel, reasoningEffort: activeReasoningEffort, ...value })
  }
  const subagents = messages.flatMap(message => message.subagents ?? [])
  const turnStatus = messages.find(message => message.role === 'assistant' && ['pending', 'streaming'].includes(message.status))?.status
  const turnBusy = Boolean(turnStatus)
  const turnUnconfirmed = unconfirmedTurns.includes(conversation?.id)
  const settingsDisabled = sending || turnBusy || turnUnconfirmed || loading || acting || !accountId || !models.length || (!conversation && !defaultsReady)
  const isWorkspaceDefault = overrides?.default_model === activeModel && overrides?.default_reasoning_effort === activeReasoningEffort
  const turnLabel = sending ? 'Submitting' : turnStatus === 'pending' ? 'Queued' : turnStatus === 'streaming' ? 'Running' : ''
  const applySavedConversation = useCallback(result => {
    setConversation(current => JSON.stringify(current) === JSON.stringify(result.conversation) ? current : result.conversation)
    setMessages(current => JSON.stringify(current) === JSON.stringify(result.messages) ? current : result.messages)
    if (!submissionsRef.current.some(turn => turn.conversationId === result.conversation.id)) {
      setUnconfirmedTurns(current => current.includes(result.conversation.id) ? current.filter(id => id !== result.conversation.id) : current)
    }
    setConversations(current => current.map(chat => chat.id === result.conversation.id ? { ...chat, ...result.conversation } : chat))
    setPollError('')
  }, [])
  const speech = useSpeech({
    conversationId: conversation?.id,
    accountId,
    workspaceId,
    messages,
    speechRef,
  })

  useEffect(() => {
    const controller = new AbortController()
    requests.current = controller
    setActing(false)
    return () => {
      controller.abort()
      selection.current += 1
      authentication.current += 1
    }
  }, [accountId, workspaceId])

  useEffect(() => {
    const controller = new AbortController()
    api.getUiSettings({ signal: controller.signal })
      .then(settings => {
        if (controller.signal.aborted) return
        if (!audioAutoSubmitTouched.current) setAudioAutoSubmit(settings?.chatgptAudioAutoSubmit === true)
        if (transcriptFontTouched.current) return
        const size = settings?.chatgptTranscriptFontSize
        if (Number.isInteger(size) && size >= 12 && size <= 24) setTranscriptFontSize(size)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const onFontSize = event => {
      const size = Number(event.detail)
      if (!Number.isInteger(size) || size < 12 || size > 24) return
      transcriptFontTouched.current = true
      setTranscriptFontSize(size)
    }
    window.addEventListener(CHATGPT_FONT_SIZE_EVENT, onFontSize)
    return () => window.removeEventListener(CHATGPT_FONT_SIZE_EVENT, onFontSize)
  }, [])

  useEffect(() => {
    const onAudioAutoSubmit = event => {
      if (typeof event.detail !== 'boolean') return
      audioAutoSubmitTouched.current = true
      setAudioAutoSubmit(event.detail)
    }
    window.addEventListener(CHATGPT_AUDIO_AUTO_SUBMIT_EVENT, onAudioAutoSubmit)
    return () => window.removeEventListener(CHATGPT_AUDIO_AUTO_SUBMIT_EVENT, onAudioAutoSubmit)
  }, [])

  useEffect(() => {
    onBusy(actingState)
    return () => onBusy(false)
  }, [actingState, onBusy])

  useEffect(() => {
    const controller = new AbortController()
    setMetricsError('')
    if (!accountId || !conversation?.id || sending || turnBusy) {
      setMetricsLoading(false)
      if (!conversation?.id) setMetrics(null)
      return () => controller.abort()
    }
    setMetricsLoading(true)
    api.get(`/conversations/${encodeURIComponent(conversation.id)}/metrics`, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return
        setMetrics(result.metrics)
        setConversations(current => current.map(chat => chat.id === conversation.id ? { ...chat, metrics: result.metrics } : chat))
      })
      .catch(failure => {
        if (!controller.signal.aborted) setMetricsError(failure.message)
      })
      .finally(() => {
        if (!controller.signal.aborted) setMetricsLoading(false)
      })
    return () => controller.abort()
  }, [accountId, conversation?.id, conversation?.updated_at, sending, turnBusy])

  useEffect(() => {
    const controller = new AbortController()
    setPollError('')
    if (!accountId || !conversation?.id || sending || loading || acting) return () => controller.abort()
    const id = conversation.id
    const version = selection.current
    const current = () => !controller.signal.aborted && version === selection.current && !isSending() && !activity.current
    let timer
    const poll = async () => {
      if (!current()) return
      try {
        const result = await readConversation(id, { signal: controller.signal })
        if (!current()) return
        applySavedConversation(result)
      } catch (failure) {
        if (current()) setPollError(`Could not refresh this chat: ${failure.message} Retrying…`)
      } finally {
        if (current()) timer = setTimeout(poll, 1500)
      }
    }
    timer = setTimeout(poll, 1500)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [accountId, workspaceId, conversation?.id, sending, loading, acting, applySavedConversation, readConversation])

  useEffect(() => {
    const controller = new AbortController()
    setListPollError('')
    if (!accountId || sending || loading || acting) return () => controller.abort()
    let timer
    const poll = async () => {
      const version = selection.current
      const current = () => !controller.signal.aborted && version === selection.current && !isSending() && !activity.current
      try {
        const result = await api.get(listPath(showArchived, workspaceId), { signal: controller.signal })
        if (!current()) return
        setConversations(result.conversations)
        setListPollError('')
      } catch (failure) {
        if (current()) setListPollError(`Could not refresh the chat list: ${failure.message} Retrying…`)
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 5000)
      }
    }
    timer = setTimeout(poll, 1500)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [accountId, workspaceId, showArchived, sending, loading, acting])

  const appendDictation = text => {
    if (requests.current?.signal.aborted) throw new Error('The composer is no longer available.')
    const current = draftRef.current
    if (!text.trim()) return current
    const combined = current && !/\s$/.test(current) ? `${current} ${text}` : `${current}${text}`
    if (!current.trim()) speechCommand.markSpeech()
    setDraft(combined, true)
    return combined
  }

  const dictation = useDictation({
    sessionId: conversation?.id || 'new',
    deferRewrite: speechCommand.active,
    mode: `${accountId}:${workspaceId || '_default'}:${planEnabled}`,
    onProgress: appendDictation,
    onFinal: (text, delivery, { autoSubmit = true } = {}) => {
      const combined = appendDictation(text)
      if (autoSubmit && combined.trim() && (delivery || audioAutoSubmit)) void send(null, combined)
    },
  })

  const refreshAuth = useCallback(async (force = false) => {
    if (submissionsRef.current.length || (activity.current && force !== true)) return
    const signal = requests.current.signal
    const version = ++authentication.current
    try {
      const result = await api.get('/auth', { signal })
      if (signal.aborted || version !== authentication.current) return
      const nextAccountId = result.authenticated ? result.account?.id : null
      if (nextAccountId !== accountId && force !== true && beforeAccountChange?.() === false) return
      setAuth(result)
      if (result.error) setError(result.error)
      if (!result.pending) setLoginUrl('')
    } catch (failure) {
      if (embedded && !signal.aborted && version === authentication.current) blockScope('Could not confirm the selected Chat account. Reload to try again.')
      if (!signal.aborted && version === authentication.current) setError(failure.message)
    }
  }, [setAuth, accountId, beforeAccountChange])

  useEffect(() => {
    refreshAuth()
    const onFocus = () => {
      if (!submissionsRef.current.length) refreshAuth()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refreshAuth])

  useEffect(() => {
    let active = true
    const signal = requests.current.signal
    const version = ++selection.current
    newDraft.current = {}
    setConversation(null)
    setMessages([])
    setConversations([])
    setTurnSelections(new Map())
    setSearch('')
    setView('chat')
    setNotice('')
    setMetrics(null)
    setWelcome(false)
    setShowArchived(false)
    loadDraft(null, false)
    if (!accountId) {
      setLoading(false)
      return () => { active = false }
    }
    const load = async () => {
      setLoading(true)
      setError('')
      const results = await Promise.allSettled([
        api.get(listPath(false, workspaceId), { signal }),
      ])
      if (!active || signal.aborted || version !== selection.current) return
      const [chats] = results
      if (chats.status === 'fulfilled') setConversations(chats.value.conversations)
      const failed = results.find(result => result.status === 'rejected')
      if (embedded && failed) {
        blockScope('Could not load conversations for this workspace. Reload to try again.')
        return
      }
      if (failed) setError(failed.reason.message)
      if (chatSelection?.chatId) {
        try {
          // A link may refer to an archived chat. Check membership before fetching its transcript.
          if (embedded && !chats.value.conversations.some(chat => chat.id === chatSelection.chatId)) {
            const archived = await api.get(listPath(true, workspaceId), { signal })
            if (!active || signal.aborted || version !== selection.current) return
            if (!archived.conversations.some(chat => chat.id === chatSelection.chatId)) throw new Error('Chat unavailable')
            setShowArchived(true)
            setConversations(archived.conversations)
          }
          const result = await readConversation(chatSelection.chatId, { signal })
          if (!active || signal.aborted || version !== selection.current) return
          if (result.conversation.account_id !== accountId || (result.conversation.workspace_id || null) !== (workspaceId || null)) {
            throw new Error('The saved chat is unavailable in this account or workspace.')
          }
          applySavedConversation(result)
          loadDraft(result.conversation.id)
        } catch (failure) {
          if (!active || signal.aborted || version !== selection.current) return
          if (embedded) {
            blockScope('The requested chat could not be opened in this account and workspace.')
            return
          }
          setError(failure.message)
          onChatChange?.(null)
        }
      }
      setLoading(false)
      if (planEnabled) {
        try {
          setWelcome(!localStorage.getItem(`chatgpt-plan-welcome:${accountId}`))
        } catch {
          setWelcome(true)
        }
      }
    }
    load()
    return () => { active = false }
  }, [accountId, workspaceId, chatSelection])

  useEffect(() => {
    const controller = new AbortController()
    if (!accountId) {
      setModels([])
      return () => controller.abort()
    }
    if (modelCatalog) setModels(modelCatalog)
    api.get('/models', { signal: controller.signal })
      .then(result => {
        if (!controller.signal.aborted) setModels(result.models)
      })
      .catch(failure => {
        if (!controller.signal.aborted) {
          setModels([])
          setError(failure.message)
        }
      })
    return () => controller.abort()
  }, [accountId, planEnabled, claudeConnected, modelCatalog])

  useEffect(() => {
    // A saved default supersedes a temporary selection on the pending draft only.
    const key = newDraft.current
    setTurnSelections(current => {
      if (!current.has(key)) return current
      const next = new Map(current)
      next.delete(key)
      return next
    })
  }, [defaultsVersion, defaultsReload])

  useEffect(() => {
    const controller = new AbortController()
    setDefaultsError('')
    if (!accountId) return () => controller.abort()
    const load = async () => {
      try {
        const result = await api.get(settingsPath(accountId, workspaceId), { signal: controller.signal })
        if (controller.signal.aborted) return
        if (result.account_id !== accountId || result.workspace_id !== (workspaceId || null)) throw new Error('The selected account or workspace changed. Reload the page.')
        const preferredModel = result.effective_settings.default_model || models[0]?.id || ''
        const preferredEffort = result.effective_settings.default_reasoning_effort
        setDefaultsState({
          version: defaultsVersion,
          reload: defaultsReload,
          overrides: result.workspace_settings,
          models,
          accountId,
          workspaceId,
          model: preferredModel,
          reasoningEffort: effortForModelChange(models, preferredModel, preferredEffort ?? 'medium'),
        })
      } catch (failure) {
        if (!controller.signal.aborted) setDefaultsError(failure.message)
      }
    }
    load()
    return () => controller.abort()
  }, [accountId, workspaceId, models, defaultsVersion, defaultsReload])

  const saveWorkspaceDefaults = async inherit => {
    if (!workspaceId || !defaultsReady || activity.current || settingsDisabled) return
    if (!inherit && (!modelConnected || !effortAvailable)) return
    const signal = requests.current.signal
    setActing(true)
    setError('')
    setNotice('')
    try {
      const result = await api.post('/settings/workspace', {
        account_id: accountId,
        workspace_id: workspaceId,
        default_model: inherit ? null : activeModel,
        default_reasoning_effort: inherit ? null : activeReasoningEffort,
      }, { signal })
      if (signal.aborted) return
      if (result.account_id !== accountId || result.workspace_id !== workspaceId) throw new Error('The selected account or workspace changed. Reload the page.')
      setDefaultsReload(current => current + 1)
      setNotice(inherit ? 'New chats in this workspace will use global defaults.' : 'Saved the model and effort for new chats in this workspace.')
    } catch (failure) {
      if (!signal.aborted) setError(failure.message)
    } finally {
      if (!signal.aborted) setActing(false)
    }
  }

  const startSignIn = async savedId => {
    if (submissionsRef.current.length || acting) return
    const signal = requests.current.signal
    authentication.current += 1
    dictation.discard()
    setActing(true)
    setError('')
    setNotice('')
    const popup = window.open('about:blank', '_blank')
    if (popup) popup.opener = null
    try {
      const result = await api.post('/auth/start', savedId ? { account_id: savedId } : {}, { signal })
      if (signal.aborted) return
      setLoginUrl(result.url)
      if (popup) popup.location.href = result.url
      setNotice('Finish signing in, then return here and refresh the connection.')
    } catch (failure) {
      popup?.close()
      if (!signal.aborted) setError(failure.message)
    } finally {
      if (!signal.aborted) setActing(false)
    }
  }

  const selectAccount = async id => {
    if (!id || submissionsRef.current.length || acting) return
    if (id !== accountId && beforeAccountChange?.() === false) return
    const signal = requests.current.signal
    const version = ++authentication.current
    dictation.discard()
    setActing(true)
    setError('')
    setNotice('')
    try {
      const result = await api.post('/auth/select', { account_id: id }, { signal })
      if (!signal.aborted && version === authentication.current) setAuth(result)
    } catch (failure) {
      if (!signal.aborted) setError(failure.message)
    } finally {
      if (!signal.aborted) setActing(false)
    }
  }

  const signOut = async () => {
    if (submissionsRef.current.length || acting) return
    if (beforeAccountChange?.() === false) return
    const signal = requests.current.signal
    authentication.current += 1
    dictation.discard()
    setActing(true)
    setError('')
    try {
      const result = await api.post('/auth/logout', {}, { signal })
      if (signal.aborted) return
      setNotice(result.message || 'Signed out. Your saved chats are kept.')
      await refreshAuth(true)
    } catch (failure) {
      if (!signal.aborted) setError(failure.message)
    } finally {
      if (!signal.aborted) setActing(false)
    }
  }

  const openConversation = async id => {
    if (acting) return
    const signal = requests.current.signal
    dictation.discard()
    const version = ++selection.current
    setLoading(true)
    setError('')
    try {
      const result = await readConversation(id, { signal })
      if (signal.aborted || version !== selection.current) return
      if (result.conversation.account_id !== accountId || (result.conversation.workspace_id || null) !== (workspaceId || null)) {
        throw new Error('This chat is unavailable in the selected account or workspace.')
      }
      applySavedConversation(result)
      setView('chat')
      loadDraft(result.conversation.id)
    } catch (failure) {
      if (!signal.aborted && version === selection.current) setError(failure.message)
    } finally {
      if (!signal.aborted && version === selection.current) setLoading(false)
    }
  }

  const newConversation = () => {
    if (acting) return
    dictation.discard()
    selection.current += 1
    if (newDraft.current.submitted) newDraft.current = {}
    setConversation(null)
    setMessages([])
    setView('chat')
    loadDraft(null)
    setError('')
    setLoading(false)
  }

  const forkConversation = async requestedMode => {
    if (!conversation || isSending() || turnBusy || turnUnconfirmed || acting || loading || activity.current) return
    const signal = requests.current.signal
    const mode = requestedMode || (conversation.can_fork_native ? 'native' : 'replay')
    dictation.discard()
    const version = ++selection.current
    setActing(true)
    setError('')
    setNotice('')
    try {
      const result = await api.post(`/conversations/${encodeURIComponent(conversation.id)}/fork`, { account_id: accountId, mode }, { signal })
      if (signal.aborted || version !== selection.current) return
      const fork = result.conversation
      setConversation(fork)
      setMessages([])
      setView('chat')
      loadDraft(fork.id)
      setShowArchived(false)
      setSearch('')
      setConversations(current => [fork, ...current.filter(chat => !chat.archived)])
      setNotice(mode === 'native' ? 'Fork created from the saved response.' : 'Replay fork created. Older tool context may be incomplete.')
      const results = await Promise.allSettled([
        api.get(`/conversations/${encodeURIComponent(fork.id)}`, { signal }),
        api.get(listPath(false, workspaceId), { signal })
      ])
      if (signal.aborted || version !== selection.current) return
      if (results[0].status === 'fulfilled') {
        setConversation(results[0].value.conversation)
        setMessages(results[0].value.messages)
      } else setError('The fork was created, but its transcript could not be loaded. Use Reload to open it.')
      if (results[1].status === 'fulfilled') setConversations(results[1].value.conversations)
    } catch (failure) {
      if (!signal.aborted && version === selection.current) setError(failure.message)
    } finally {
      if (!signal.aborted) setActing(false)
    }
  }

  const runStoryAction = async action => {
    if (activity.current || loading || isSending()) return
    const signal = requests.current.signal
    const version = selection.current
    const current = () => !signal.aborted && version === selection.current
    let target = conversation
    setActing(true)
    try {
      if (!target) {
        const result = await api.post('/conversations', {
          account_id: accountId,
          workspace_id: workspaceId || null,
          model: activeModel,
          reasoning_effort: activeReasoningEffort,
        }, { signal })
        target = result.conversation
      }
      if (current()) await action(target.id, signal)
    } finally {
      if (current() && target && !conversation) {
        setConversation(target)
        setConversations(chats => [target, ...chats])
        saveTurnSelection(`${selectionScope}:${target.id}`, { model: activeModel, reasoningEffort: activeReasoningEffort })
        loadDraft(target.id)
      }
      if (!signal.aborted) setActing(false)
    }
  }

  const addAttachments = async files => {
    if (settingsDisabled || !modelConnected || !effortAvailable || activity.current || isSending()) return
    if (Array.from(files).some(file => Array.isArray(attachmentKinds) && !attachmentKinds.includes(attachmentType(file.name)?.kind))) {
      setError('This model does not support one or more selected files. Choose supported files or another model.')
      return
    }
    const entries = attachments.stage(files)
    if (!entries.some(item => item.status === 'uploading')) return
    const signal = requests.current.signal
    const version = selection.current
    let target = conversation
    let key = attachments.scope
    try {
      if (!target) {
        setActing(true)
        const result = await api.post('/conversations', { account_id: accountId, model: activeModel, reasoning_effort: activeReasoningEffort, workspace_id: workspaceId || null }, { signal })
        if (signal.aborted || version !== selection.current) throw new Error('Chat selection changed. Remove the files and attach them again.')
        target = result.conversation
        newDraft.current.submitted = true
        const value = draftRef.current
        writeComposerDraft(workspaceId, target.id, value)
        writeComposerDraft(workspaceId, null, '')
        key = attachments.move(target.id)
        setConversation(target)
        setConversations(current => [target, ...current])
        loadDraft(target.id)
        saveTurnSelection(`${selectionScope}:${target.id}`, { model: activeModel, reasoningEffort: activeReasoningEffort })
      }
      await attachments.upload(key, entries, target.id, signal)
    } catch (failure) {
      attachments.fail(key, entries, failure.message)
    } finally {
      if (!conversation && !signal.aborted) setActing(false)
    }
  }

  const send = async (event, transcribedDraft) => {
    event?.preventDefault()
    if (isSending() || turnBusy || turnUnconfirmed || loading || acting) return
    if (transcribedDraft === undefined && dictation.finishForSubmit('send')) return
    const submittedDraft = transcribedDraft ?? draftRef.current
    if (speechCommand.matches(submittedDraft)) {
      setActing(true)
      try {
        await speechCommand.submit(submittedDraft, { hasAttachments: attachments.items.length > 0 })
      } finally {
        setActing(false)
      }
      return
    }
    if (!modelConnected || !effortAvailable || (!conversation && !defaultsReady)) return
    const submittedAttachments = attachments.snapshot()
    if (attachments.blocked || unsupportedAttachments || submittedAttachments.some(item => item.status !== 'ready')) return
    const content = submittedDraft.trim()
    if (!content && !submittedAttachments.length) return
    speechCommand.dismiss()
    const signal = requests.current.signal
    if (signal.aborted) return
    const version = ++selection.current
    const current = () => !signal.aborted && version === selection.current
    const turn = {
      workspaceId,
      conversationId: conversation?.id || null,
      draft: newDraft.current,
      settings: { model: activeModel, reasoningEffort: activeReasoningEffort },
    }
    saveTurnSelection(turnSelectionKey, turn.settings)
    updateSubmissions(turns => [...turns, turn])
    if (turn.conversationId) turnVersions.current.set(turn.conversationId, turn)
    setError('')
    setNotice('')
    let activeConversation = conversation
    // Reserve the new-chat draft so another new chat can be composed during creation.
    if (!activeConversation) {
      turn.draft.submitted = true
      setDraft('')
    }
    try {
      if (!activeConversation) {
        const result = await api.post('/conversations', { account_id: accountId, model: turn.settings.model, reasoning_effort: turn.settings.reasoningEffort, workspace_id: workspaceId || null })
        activeConversation = result.conversation
        saveTurnSelection(`${selectionScope}:${activeConversation.id}`, turn.settings)
        turn.conversationId = activeConversation.id
        turnVersions.current.set(activeConversation.id, turn)
        updateSubmissions(turns => [...turns])
        writeComposerDraft(workspaceId, activeConversation.id, submittedDraft)
        if (current()) {
          setConversation(activeConversation)
          setConversations(chats => [activeConversation, ...chats])
          loadDraft(activeConversation.id)
        }
      }
      setUnconfirmedTurns(ids => [...ids.filter(id => id !== activeConversation.id), activeConversation.id])
      // Enqueue belongs to this conversation and must survive selection changes.
      const result = await api.sendMessage(activeConversation.id, content, filesEnabled, turn.settings.model, turn.settings.reasoningEffort, {}, submittedAttachments.map(item => item.id), accountId)
      attachments.clear(attachments.scope, submittedAttachments)
      saveSubmittedDraft(activeConversation.id, '', submittedDraft)
      if (!current()) return
      setUnconfirmedTurns(ids => ids.filter(id => id !== activeConversation.id))
      setConversation(result.conversation)
      setMessages(saved => [
        ...saved.filter(message => !result.messages.some(received => received.id === message.id)),
        ...result.messages,
      ])
      setConversations(chats => chats.map(chat => chat.id === result.conversation.id ? { ...chat, ...result.conversation } : chat))
    } catch (failure) {
      if (current()) setError(failure.message)
      if (activeConversation) {
        try {
          const saved = await api.get(`/conversations/${encodeURIComponent(activeConversation.id)}`)
          setUnconfirmedTurns(ids => ids.filter(id => id !== activeConversation.id))
          if (current()) applySavedConversation(saved)
        } catch {
          if (current()) setNotice('The saved transcript could not be loaded. Use Reload to try again.')
        }
      } else {
        turn.draft.submitted = false
        saveSubmittedDraft(null, submittedDraft, '')
      }
    } finally {
      if (turn.conversationId) turnVersions.current.set(turn.conversationId, {})
      updateSubmissions(turns => turns.filter(item => item !== turn))
    }
  }

  const toggleArchived = async () => {
    if (acting || loading) return
    const signal = requests.current.signal
    const next = !showArchived
    setActing(true)
    setError('')
    try {
      const result = await api.get(listPath(next, workspaceId), { signal })
      if (signal.aborted) return
      setConversations(result.conversations)
      setShowArchived(next)
      setSearch('')
    } catch (failure) {
      if (!signal.aborted) setError(failure.message)
    } finally {
      if (!signal.aborted) setActing(false)
    }
  }

  const exportConversation = async id => {
    const signal = requests.current.signal
    try {
      const result = await api.get(`/conversations/${encodeURIComponent(id)}/export`, { signal })
      if (signal.aborted) return
      const url = URL.createObjectURL(new Blob([JSON.stringify(result)], { type: 'application/json' }))
      const link = document.createElement('a')
      link.href = url
      link.download = `chat-${id}.json`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch (failure) {
      if (!signal.aborted) setError(failure.message)
    }
  }

  const archiveConversation = async chat => {
    if (isSending() || acting || loading) return
    const signal = requests.current.signal
    const archived = !chat.archived
    setActing(true)
    setError('')
    try {
      await api.post(`/conversations/${encodeURIComponent(chat.id)}/archive`, { archived }, { signal })
      if (signal.aborted) return
      setConversations(current => current.filter(item => item.id !== chat.id))
      setConversation(current => current?.id === chat.id ? { ...current, archived } : current)
      setNotice(archived ? 'Chat archived.' : 'Chat restored.')
    } catch (failure) {
      if (!signal.aborted) setError(failure.message)
    } finally {
      if (!signal.aborted) setActing(false)
    }
  }

  const pinConversation = async chat => {
    if (isSending() || acting || loading) return
    const signal = requests.current.signal
    setActing(true)
    setError('')
    try {
      const result = await api.post(`/conversations/${encodeURIComponent(chat.id)}/pin`, { pinned: !chat.pinned }, { signal })
      if (signal.aborted) return
      setConversations(current => current.map(item => item.id === chat.id ? { ...item, ...result.conversation } : item))
      setConversation(current => current?.id === chat.id ? { ...current, pinned: result.conversation.pinned } : current)
      setNotice(result.conversation.pinned ? 'Chat pinned.' : 'Chat unpinned.')
    } catch (failure) {
      if (!signal.aborted) setError(failure.message)
    } finally {
      if (!signal.aborted) setActing(false)
    }
  }

  const renameConversation = async (chat, title) => {
    if (isSending() || activity.current || acting || loading) return false
    const signal = requests.current.signal
    const version = selection.current
    setActing(true)
    setError('')
    setNotice('')
    try {
      const result = await api.post(`/conversations/${encodeURIComponent(chat.id)}/rename`, { title }, { signal })
      if (signal.aborted || version !== selection.current) return false
      setConversations(current => current.map(item => item.id === chat.id ? { ...item, title: result.conversation.title } : item))
      setConversation(current => current?.id === chat.id ? { ...current, title: result.conversation.title } : current)
      setNotice('Chat renamed.')
      return true
    } catch (failure) {
      if (!signal.aborted && version === selection.current) setError(failure.message)
      return false
    } finally {
      if (!signal.aborted) setActing(false)
    }
  }

  const dismissWelcome = () => {
    try {
      localStorage.setItem(`chatgpt-plan-welcome:${accountId}`, '1')
    } catch {
      // The notice can still be dismissed when browser storage is unavailable.
    }
    setWelcome(false)
  }

  const query = search.trim().toLowerCase()
  const visibleConversations = query
    ? conversations.filter(chat => (chat.title || 'New chat').toLowerCase().includes(query) || (chat.model || '').toLowerCase().includes(query) || (chat.reference_id || conversationReference(chat.id) || '').includes(query))
    : conversations
  const groupedConversations = groupConversations(visibleConversations)

  const connectionTone = !auth
    ? 'neutral'
    : auth.authenticated && (planEnabled || models.length)
      ? 'success'
      : auth.authenticated
        ? 'warning'
        : 'neutral'

  const connectionLabel = !auth
    ? 'Checking'
    : auth.authenticated && planEnabled
      ? 'ChatGPT plan connected'
      : auth.authenticated
        ? 'Signed in'
        : 'Not connected'

  const accountName = auth?.account?.email || auth?.account?.label || 'Connect ChatGPT'

  return (
    <DevScope id="tzqky7w" state={{ accountId, loading, sending, acting }}>
      <main className="chatgpt">
        {navigationTarget && createPortal(<DevScope id="5hd37gr" state={{ accountId, chatCount: conversations.length }}>
          <aside className="chatgpt__sidebar column">
            <div className="chatgpt__sidebar-top column">
              <header className="chatgpt__brand row">
                <div className="chatgpt__brand-title column">
                  <span className="chatgpt__eyebrow">Personal workspace</span>
                  <h1>Chat</h1>
                </div>
                <Button devId="p5afy22" type="button" variant="primary" size="sm" onClick={() => {
                  if (onSelectChat()) newConversation()
                }} disabled={!accountId || acting}>New chat</Button>
              </header>
              {embedded ? <p className="account__name">{accountName}</p> : <DevScope id="13vxs3u" state={{ accountId, authenticated: Boolean(auth?.authenticated), planEnabled, acting }}>
                <section className="account" aria-label="Chat account">
                  <details className="account__options">
                    <AccountTrigger
                      accountName={accountName}
                      connectionTone={connectionTone}
                      connectionLabel={connectionLabel}
                    />
                    <AccountOptions
                      auth={auth}
                      accountId={accountId}
                      accountName={accountName}
                      planEnabled={planEnabled}
                      connectionTone={connectionTone}
                      connectionLabel={connectionLabel}
                      acting={acting}
                      sending={submissions.length > 0}
                      loading={loading}
                      loginUrl={loginUrl}
                      onSelectAccount={selectAccount}
                      onStartSignIn={startSignIn}
                      onRefreshAuth={refreshAuth}
                      onSignOut={signOut}
                    />
                  </details>
                </section>
              </DevScope>}
            </div>
            {error && <p className="chatgpt-settings__error" role="alert">{error}</p>}
            {notice && <p className="chatgpt__hint" role="status">{notice}</p>}
            {loginUrl && <a className="account__signin-link" href={loginUrl} target="_blank" rel="noreferrer">Open sign-in page</a>}
            <div className="chatgpt__history column">
              <div className="row chatgpt__history-header">
                <h2 className="chatgpt__section-title">{showArchived ? 'Archived chats' : 'Saved chats'}</h2>
                <span className="chatgpt__count">{query ? `${visibleConversations.length} / ${conversations.length}` : conversations.length}</span>
                {accountId && <Button devId="k3w8z5d" type="button" variant="ghost" size="sm" onClick={toggleArchived} disabled={acting || loading}>{showArchived ? 'Back' : 'Archived'}</Button>}
              </div>
              {conversations.length > 0 && (
                <DevScope id="fcxnq67">
                  <div className="chatgpt__search row">
                    <input type="search" className="chatgpt__search-input" value={search} onChange={event => setSearch(event.target.value)} placeholder="Filter saved chats…" aria-label="Filter saved chats" />
                    {query && <Button devId="x4p9m2k" type="button" variant="ghost" size="sm" onClick={() => setSearch('')}>Clear</Button>}
                  </div>
                </DevScope>
              )}
              <DevScope id="6tnjmg9" state={{ chatCount: visibleConversations.length, loading }}>
                <nav className="chat-list column" aria-label="Saved chats">
                  {groupedConversations.map(group => (
                    <div key={group.label} className="chat-list__group column">
                      <div className="row chat-list__group-header">
                        <span className="chat-list__group-label">{group.label}</span>
                        <span className="chat-list__group-count">{group.items.length}</span>
                      </div>
                      <div className="chat-list__group-items column">
                        {group.items.map(chat => {
                          const isActive = conversation?.id === chat.id
                          const inWorkspace = (chat.workspace_id || null) === (workspaceId || null)
                          const inUse = isActive && inWorkspace
                          const chatModel = models.find(item => item.id === chat.model)
                          const modelLabel = chatModel?.name || chat.model
                          const showCacheTimer = !API_KEY_PROVIDERS[modelProvider(chat.model, chatModel)] && (!isActive || !apiKeyProvider)
                          return (
                            <DevScope id="rnpvzst" key={chat.id} state={{ chatId: chat.id, active: isActive, inUse, archived: Boolean(chat.archived), pinned: Boolean(chat.pinned) }}>
                              <div className={`chat-list__entry${chat.archived ? ' chat-list__entry--archived' : ''}${isActive ? ' chat-list__entry--active' : ''}${inUse ? ' chat-list__entry--in-use' : ''}${chat.pinned ? ' chat-list__entry--pinned' : ''}`}>
                                <button type="button" className={`chat-list__item column${isActive ? ' chat-list__item--active' : ''}${chat.pinned ? ' chat-list__item--pinned' : ''}`} aria-current={isActive ? 'page' : undefined} onClick={() => {
                                  if (onSelectChat()) openConversation(chat.id)
                                }} disabled={acting}>
                                  <div className="row chat-list__row">
                                    <span className="chat-list__title">{chat.title || 'New chat'}</span>
                                  </div>
                                  <div className="row chat-list__footer">
                                    {modelLabel && <span className="chat-list__meta">{modelLabel}</span>}
                                    {isActive && <Badge variant={turnLabel ? 'info' : 'success'} size="small">{turnLabel || 'Active'}</Badge>}
                                    <span className="chat-list__date">{formatChatDate(chat.updated_at || chat.created_at)}</span>
                                  </div>
                                  <div className="chat-list__stats column">
                                    {showCacheTimer && <CacheTimer lastActivityAt={chat.metrics?.cache?.lastActivityAt} active={isActive && turnStatus === 'streaming'} />}
                                    <ContextSpend metrics={chat.metrics} />
                                  </div>
                                </button>
                                <ReferenceCopy reference={chat.reference_id || conversationReference(chat.id)} label="chat" />
                                <div className="row chat-list__actions">
                                  <button
                                    type="button"
                                    className={`chat-list__action chat-list__pin${chat.pinned ? ' chat-list__pin--on' : ''}`}
                                    title={chat.pinned ? 'Unpin chat' : 'Pin chat'}
                                    aria-label={`${chat.pinned ? 'Unpin' : 'Pin'} ${chat.title || 'New chat'}`}
                                    aria-pressed={Boolean(chat.pinned)}
                                    disabled={sending || acting || loading}
                                    onClick={event => {
                                      event.stopPropagation()
                                      pinConversation(chat)
                                    }}
                                  >
                                    <PinIcon filled={chat.pinned} />
                                  </button>
                                  <RenameConversation conversation={chat} disabled={sending || acting || loading} onRename={renameConversation} compact />
                                  <DevScope id="s486mp5" state={{ conversationId: chat.id }}>
                                    {embedded ? <button
                                      type="button"
                                      className="chat-list__action chat-list__download"
                                      title="Export JSON"
                                      aria-label={`Export ${chat.title || 'New chat'} as JSON`}
                                      onClick={() => exportConversation(chat.id)}
                                    >
                                      <DownloadIcon />
                                    </button> : <a
                                      className="chat-list__action chat-list__download"
                                      href={api.exportUrl(chat.id)}
                                      download
                                      title="Export JSON"
                                      aria-label={`Export ${chat.title || 'New chat'} as JSON`}
                                      onClick={event => event.stopPropagation()}
                                    >
                                      <DownloadIcon />
                                    </a>}
                                  </DevScope>
                                  <DevScope id="m7r2q9t">
                                    <button
                                      type="button"
                                      className={`chat-list__action chat-list__archive${chat.archived ? ' chat-list__archive--restore' : ''}`}
                                      title={chat.archived ? 'Restore chat' : 'Archive chat'}
                                      aria-label={`${chat.archived ? 'Restore' : 'Archive'} ${chat.title || 'New chat'}`}
                                      disabled={sending || acting || loading}
                                      onClick={event => {
                                        event.stopPropagation()
                                        archiveConversation(chat)
                                      }}
                                    >
                                      {chat.archived ? <RestoreIcon /> : <TrashIcon />}
                                    </button>
                                  </DevScope>
                                </div>
                              </div>
                            </DevScope>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                  {!visibleConversations.length && (
                    <DevScope id="6nf1ylg" state={{ loading }}>
                      <div className="chat-list__empty column card-section">
                        {loading ? (
                          <div className="chat-list__skeletons column">
                            <Skeleton shape="row" count={3} />
                            <p className="chatgpt__hint">Loading saved chats…</p>
                          </div>
                        ) : (
                          <>
                            <strong className="chat-list__empty-title">{query ? 'No matching chats' : showArchived ? 'No archived chats' : 'No saved chats yet'}</strong>
                            <p className="chatgpt__hint">{query ? 'No saved chats match your filter.' : 'Start a conversation to save it locally in your workspace.'}</p>
                            {query && <Button devId="c8v2n1q" type="button" variant="secondary" size="sm" onClick={() => setSearch('')}>Reset filter</Button>}
                          </>
                        )}
                      </div>
                    </DevScope>
                  )}
                </nav>
              </DevScope>
            </div>
          </aside>
        </DevScope>, navigationTarget)}
        <DevScope id="dozi20a" state={{ conversationId: conversation?.id || null, sending, loading }}>
          <section
            className="chatgpt__conversation column"
            aria-label="Conversation"
            style={Number.isInteger(transcriptFontSize) ? { '--chatgpt-font-size': `${transcriptFontSize}px` } : undefined}
          >
            <div className="chatgpt__conversation-body column" data-speech-scroll="">
              <DevScope id="ami0shc" state={{ conversationId: conversation?.id || null, view, sending, workspaceId: workspaceId || '' }}>
                <header className="chatgpt__topbar row">
                <div className="column chatgpt__heading">
                  <DevScope id="3yj7oam" state={{ conversationId: conversation?.id || null }}>
                    <div className="row chatgpt__title-row">
                      <h2>{conversation?.title || 'New conversation'}</h2>
                      {!embedded && accountId && <WorkspacePicker devId="c9hdrws" accountId={accountId} workspaceId={workspaceId} inline />}
                      {conversation && <DevScope id="vejyyyp" state={{ conversationId: conversation.id }}><RenameConversation key={conversation.id} conversation={conversation} disabled={sending || acting || loading} onRename={renameConversation} /></DevScope>}
                      {activeModelName && <Badge variant="neutral" size="small">{activeModelName}</Badge>}
                      {turnLabel && <Badge variant="info" size="small">{turnLabel}</Badge>}
                    </div>
                  </DevScope>
                  {workspaceId && defaultsReady && (
                    <div className="row chatgpt__defaults">
                      <span className="chatgpt__control-label">
                        New chats · {defaultModelName || 'Model unavailable'} ({overrides?.default_model ? 'workspace' : 'global'}) · {defaultEffortName} effort ({overrides?.default_reasoning_effort ? 'workspace' : 'global'})
                      </span>
                      {!isWorkspaceDefault && (
                        <Button type="button" variant="secondary" size="sm" disabled={settingsDisabled || !modelConnected || !effortAvailable} onClick={() => saveWorkspaceDefaults(false)} title="Save the selected model and effort for new chats in this workspace">Set as workspace default</Button>
                      )}
                      {hasOverrides && (
                        <Button type="button" variant="ghost" size="sm" disabled={settingsDisabled} onClick={() => saveWorkspaceDefaults(true)} title="Clear the workspace model and effort overrides">Use global defaults</Button>
                      )}
                    </div>
                  )}
                  <p className="chatgpt__hint">Saved locally in your database.{provider === 'openai' && ' Existing ChatGPT web history is not imported.'}</p>
                </div>
                <DevScope id="p5q26vw" state={{ model: activeModel, filesEnabled }}>
                  <div className="row chatgpt__toolbar">
                    <DevScope id="qbu5tya" state={{ view }}>
                      <nav className="row chatgpt__tabs" role="tablist" aria-label="Conversation views">
                        <DevScope id="be982y3" state={{ tabId: 'chat', active: view === 'chat' }}>
                          <Button type="button" role="tab" aria-selected={view === 'chat'} variant={view === 'chat' ? 'secondary' : 'ghost'} size="sm" onClick={() => setView('chat')}>Chat</Button>
                        </DevScope>
                        {accountId && (
                          <DevScope id="rp4q8yp" state={{ tabId: 'story', active: view === 'story' }}>
                            <Button type="button" role="tab" aria-selected={view === 'story'} variant={view === 'story' ? 'secondary' : 'ghost'} size="sm" disabled={loading || acting || sending || dictation.recording || dictation.pending} onClick={() => setView('story')}>Story</Button>
                          </DevScope>
                        )}
                        <DevScope id="8kv3vza" state={{ tabId: 'metrics', active: view === 'metrics' }}>
                          <Button type="button" role="tab" aria-selected={view === 'metrics'} variant={view === 'metrics' ? 'secondary' : 'ghost'} size="sm" onClick={() => setView('metrics')}>Metrics</Button>
                        </DevScope>
                        <DevScope id="f7m2vqs" state={{ tabId: 'subagents', active: view === 'subagents' }}>
                          <Button type="button" role="tab" aria-selected={view === 'subagents'} variant={view === 'subagents' ? 'secondary' : 'ghost'} size="sm" onClick={() => setView('subagents')}>Subagents ({subagents.length})</Button>
                        </DevScope>
                      </nav>
                    </DevScope>
                    <DevScope id="u8owjom" state={{ model: activeModel }}>
                      <div className="row chatgpt__model">
                        <span className="chatgpt__control-label">Model</span>
                        <DropdownTypeahead
                          defaultValue={activeModel}
                          options={modelOptions(models, activeModel)}
                          change={model => chooseTurnSettings({ model, reasoningEffort: effortForModelChange(models, model, activeReasoningEffort) })}
                          filterable
                        >
                          <DropdownTypeaheadTrigger placeholder={accountId ? 'Choose a model' : 'Sign in to choose'} disabled={settingsDisabled} aria-label="Model" />
                          <DropdownTypeaheadMenu filterPlaceholder="Find a model" emptyMessage="No models" />
                        </DropdownTypeahead>
                      </div>
                    </DevScope>
                    {reasoningEfforts.length > 0 && <DevScope id="rffrt9k" state={{ reasoningEffort: activeReasoningEffort }}>
                      <label className="row chatgpt__effort">
                        <span className="chatgpt__control-label">Effort</span>
                        <select value={activeReasoningEffort} onChange={event => chooseTurnSettings({ reasoningEffort: event.target.value })} disabled={settingsDisabled}>
                          {!effortAvailable && <option value={activeReasoningEffort}>{activeReasoningEffortName} (unavailable)</option>}
                          {reasoningEfforts.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
                        </select>
                      </label>
                    </DevScope>}
                    <DevScope id="vppb8mz" state={{ filesEnabled }}>
                      <label className={`row chatgpt__files${filesEnabled ? ' chatgpt__files--active' : ''}`} title={supportsTools ? 'Allow reading saved notes and saving files when you ask' : 'Workspace tools are unavailable for this model'}>
                        <input type="checkbox" checked={filesEnabled} onChange={event => setFilesRequested(event.target.checked)} disabled={sending || !supportsTools} />
                        <span>Workspace files</span>
                      </label>
                    </DevScope>
                    {conversation && <Button devId="qglxpk0" type="button" variant="ghost" size="sm" disabled={sending || loading} onClick={() => openConversation(conversation.id)}>Reload</Button>}
                    {conversation && <ForkConversation devId="3wxhlqz" conversation={conversation} disabled={sending || turnBusy || turnUnconfirmed || acting || loading} onFork={forkConversation} />}
                  </div>
                </DevScope>
                </header>
              </DevScope>
              {(error || pollError || listPollError || turnUnconfirmed || defaultsError || selectionError || notice || showPlanWelcome) && (
                <div className="chatgpt__banners column">
                  {selectionError && (
                    <div className="chatgpt__alert chatgpt__alert--error row" role="alert">
                      <span>{selectionError}</span>
                    </div>
                  )}
                  {turnUnconfirmed && !sending && (
                    <div className="chatgpt__alert row" role="status">
                      <span>Checking whether this turn was queued before allowing another message.</span>
                    </div>
                  )}
                  {defaultsError && (
                    <div className="chatgpt__alert chatgpt__alert--error row" role="alert">
                      <span>Could not load new-chat defaults: {defaultsError}</span>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setDefaultsReload(current => current + 1)}>Retry</Button>
                    </div>
                  )}
                  {error && (
                    <DevScope id="bjla4cf">
                      <div className="chatgpt__alert chatgpt__alert--error row" role="alert">
                        <span>{error}</span>
                        <Button devId="6v3mkqh" type="button" variant="ghost" size="sm" onClick={() => setError('')}>Dismiss</Button>
                      </div>
                    </DevScope>
                  )}
                  {(pollError || listPollError) && (
                    <div className="chatgpt__alert chatgpt__alert--error row" role="status">
                      <span>{pollError || listPollError}</span>
                    </div>
                  )}
                  {notice && (
                    <DevScope id="siuiq9w">
                      <div className="chatgpt__alert row" role="status">
                        <span>{notice}</span>
                        <Button devId="scukqpo" type="button" variant="ghost" size="sm" onClick={() => setNotice('')}>Dismiss</Button>
                      </div>
                    </DevScope>
                  )}
                  {showPlanWelcome && (
                    <DevScope id="hc71fnf">
                      <section className="chatgpt__welcome row card-section" role="dialog" aria-labelledby="plan-welcome-title">
                        <div className="column chatgpt__welcome-copy">
                          <h3 id="plan-welcome-title">You are using your ChatGPT plan</h3>
                          <p>Eligible requests use your plan or available credits. <DevScope id="qw8rlsp"><a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage usage in ChatGPT settings.</a></DevScope></p>
                        </div>
                        <Button devId="otlhn3j" type="button" variant="secondary" size="sm" onClick={dismissWelcome}>Got it</Button>
                      </section>
                    </DevScope>
                  )}
                </div>
              )}
              {accountId && (
                <StoryPanel
                  devId="ji1y21p"
                  key={`${selectionScope}:${conversation?.id || 'new'}`}
                  visible={view === 'story'}
                  api={api}
                  accountId={accountId}
                  conversationId={conversation?.id}
                  scope={selectionScope}
                  drafts={storyDrafts.current}
                  model={activeModel}
                  effort={activeReasoningEffort}
                  modelReady={!settingsDisabled && modelConnected && effortAvailable}
                  disabled={loading || acting || sending || turnBusy || turnUnconfirmed}
                  runAction={runStoryAction}
                />
              )}
              {view === 'story' ? null : view === 'metrics' ? (
                <div className="chatgpt__metrics-pane">
                  {conversation ? <ChatMetrics metrics={metrics?.conversationId === conversation.id ? metrics : null} loading={metricsLoading} error={metricsError} /> : <p className="chatgpt__hint">Select a chat to see its context and token usage.</p>}
                </div>
              ) : view === 'subagents' ? (
                <ChatSubagents
                  key={conversation?.id}
                  subagents={subagents}
                  accountId={accountId}
                  workspaceId={conversation ? conversation.workspace_id : workspaceId}
                  conversationId={conversation?.id}
                />
              ) : <Transcript
                accountId={accountId}
                workspaceId={conversation ? conversation.workspace_id : workspaceId}
                speechRef={speechRef}
                speech={speech}
                conversationId={conversation?.id}
                devId="kt89bkl"
                key={conversation?.id || 'new'}
                messages={messages}
                busy={sending || turnBusy}
                modelName={activeModelName}
                filesEnabled={filesEnabled}
                onSuggestion={text => setDraft(text)}
              />}
            </div>
            {view === 'chat' && <div className="chatgpt__composer-shell">
              <Composer
                devId="2twlua9"
                draft={draft}
                onDraft={value => {
                  if (!value) speechCommand.dismiss()
                  setDraft(value)
                }}
                onSend={send}
                attachments={attachments.items}
                accountId={accountId}
                attachmentScope={attachments.scope}
                attachmentsBlocked={attachments.blocked || unsupportedAttachments}
                attachmentKinds={attachmentKinds}
                attachmentError={unsupportedAttachments ? 'Remove files this model does not support, or choose another model.' : ''}
                provider={provider}
                onAttach={addAttachments}
                onRemoveAttachment={attachments.remove}
                dictation={dictation}
                dictationDisabled={turnBusy || turnUnconfirmed || loading || acting || speechCommand.locked}
                speechCommand={speechCommand}
                speech={speech}
                disabled={loading || acting || (!speechCommand.active && (!modelConnected || !effortAvailable || (!conversation && !defaultsReady)))}
                turnPending={turnBusy || turnUnconfirmed}
                sending={sending}
                modelConnected={modelConnected}
                modelName={activeModelName}
                filesEnabled={filesEnabled}
              />
            </div>}
          </section>
        </DevScope>
      </main>
    </DevScope>
  )
}

export default ChatWorkspace
