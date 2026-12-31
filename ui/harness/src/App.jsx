import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import PanelSlot from './common/PanelSlot'
import { hasUnsavedEditorDrafts } from './components/Editor/useOpenFiles'
import {
  Button,
  createHarnessPlugin,
  DevInspector,
  DevScope,
  PopupDisplay,
  useBrowserLocation,
  useMediaQuery,
} from 'component-library'
import SessionsSidebar from './components/SessionsSidebar'
import SessionView from './components/SessionView'
import CouncilRunView from './components/CouncilRunView'
import ErrorBoundary from './components/ErrorBoundary'
import { clearComposer, loadComposer } from './components/Session/composerDrafts'
import { clearPromptSubmission } from './components/Session/usePromptSubmission'
import RunningJobsNav from './components/RunningJobsNav'
import WorkspaceTerminal from './components/Terminal/WorkspaceTerminal'
import AppPlaceholder from './components/AppPlaceholder'
import KanbanView from './pages/KanbanView'
import { DesktopLayout, MobileLayout, MOBILE_CHAT, MOBILE_JOBS, MOBILE_SESSIONS } from './components/AppLayout'
import { createPanelComponents, EDITOR_PANEL, PANEL_CLOSE_PARAMS, PANEL_OPEN_PARAMS } from './components/AppPanels'
import { restoreStoredWorkspace, selectionFromUrl, storeWorkspace, urlWithSelection } from './appUrl'
import useWorkspaces from './useWorkspaces'
import useAppViewport, { COMPACT_QUERY } from './useAppViewport'
import useProviders from './useProviders'
import useWorkspaceSessions from './useWorkspaceSessions'
import { prefetchWorkspaces } from './useSessionList'
import useRunningJobs from './useRunningJobs'
import { isActiveJob } from './common/jobs'
import useRegistry from './useRegistry'
import { onSurface, SESSION_SURFACE } from './common/modeSurfaces'
import useTranscriptFontSize from './useTranscriptFontSize'
import useHotkeys from './useHotkeys'
import useNewChatHotkey from './useNewChatHotkey'
import useNavigationHotkeys from './useNavigationHotkeys'
import { DEFAULT_NEW_SESSION_HOTKEYS, HOTKEY_ACTIONS, allowsChatDictation } from './hotkeys'
import useKeypad from './useKeypad'
import KeypadSettings from './components/KeypadSettings'
import Notepad from './components/Notepad/Notepad'
import Briefing from './components/Briefing/Briefing'
import CompletionDelivery from './components/CompletionDelivery'
import ConversationBar from './components/Conversation/ConversationBar'
import SpeechCommandPage from '../../chat/src/pages/SpeechCommandPage.jsx'
import useBriefing from './components/Briefing/useBriefing'
import { getModelSettings, patchModelSettings } from './api/index.js'
import { splitId, tagId } from './common/serviceRoutes'
import { WorkspaceContext, useWorkspaceApi, useWorkspaceId } from './common/workspaceApi'
import { refreshPushSubscription } from './common/pushNotifications'
import { resumeLocalCompletions } from './common/localCompletion'
import './App.css'

const HARNESS_WORKSPACE = { name: 'harness', cwdPatterns: [/\/harness\/?$/], label: 'harness' }
const SIDEBAR_TOOLS = ['editor', 'terminal', 'git']

// Saved composer state is replayed when a session loads, so a bad entry can break every load.
const resetSessionState = (sessionId) => {
  clearComposer(sessionId)
  clearPromptSubmission(sessionId)
}

restoreStoredWorkspace()
resumeLocalCompletions()

const App = () => {
  useAppViewport()
  const [conversation, setConversation] = useState(false)
  const [inspector, setInspector] = useState({ forms: [], views: [] })
  const { url, navigate } = useBrowserLocation()
  const catalog = useWorkspaces()
  const { workspaceId, sessionId, term } = selectionFromUrl(url)
  const machine = splitId(workspaceId).machine || splitId(sessionId).machine || catalog.self
  const activeWorkspaceId = tagId(workspaceId, machine)
  const activeId = tagId(sessionId, machine)
  const activeTerm = tagId(term, machine)
  const scope = activeWorkspaceId || (machine ? `@${machine}` : null)

  useEffect(() => {
    if (workspaceId !== activeWorkspaceId || sessionId !== activeId || term !== activeTerm) {
      navigate(urlWithSelection(url, activeWorkspaceId, activeId, undefined, undefined, activeTerm).href, { replace: true })
    }
  }, [url, navigate, workspaceId, activeWorkspaceId, sessionId, activeId, term, activeTerm])

  if (!catalog.routesReady) return null
  return (
    <DevInspector enabled={import.meta.env.DEV} forms={inspector.forms} views={inspector.views}>
      <ConversationBar devId="7uf18gq" activeId={activeId} enabled={conversation} setEnabled={setConversation} />
      <CompletionDelivery conversation={conversation} />
      <WorkspaceContext.Provider key={machine || ''} value={scope}>
        <WorkspaceApp catalog={catalog} url={url} navigate={navigate} activeWorkspaceId={activeWorkspaceId} activeId={activeId} term={activeTerm} onInspector={setInspector} />
      </WorkspaceContext.Provider>
    </DevInspector>
  )
}

const WorkspaceApp = ({ catalog, url, navigate, activeWorkspaceId, activeId, term, onInspector }) => {
  const { view, file, councilId, visionId } = selectionFromUrl(url)
  const api = useWorkspaceApi()
  const workspaceScope = useWorkspaceId()
  const harnessPlugin = useMemo(() => createHarnessPlugin({
    client: {
      ...api,
      getModelSettings: id => getModelSettings(id || (api.machine ? `@${api.machine}` : null)),
      patchModelSettings: (id, values) => patchModelSettings(id || (api.machine ? `@${api.machine}` : null), values),
      stopSession: api.stop,
    },
    workspace: HARNESS_WORKSPACE,
    preferredWorkspaceId: activeWorkspaceId,
    uiName: 'Harness',
  }), [api, activeWorkspaceId])
  useEffect(() => {
    onInspector({ forms: harnessPlugin.forms, views: harnessPlugin.views })
  }, [harnessPlugin, onInspector])
  useEffect(() => { refreshPushSubscription(api).catch(() => {}) }, [api])
  const editorNavigationGuard = useRef(null)
  const [toolHost] = useState(() => {
    const host = document.createElement('div')
    host.className = 'app__tool-host'
    return host
  })
  const mobile = useMediaQuery(COMPACT_QUERY)
  const [mobilePane, setMobilePane] = useState(() => (activeId || councilId || visionId ? MOBILE_CHAT : MOBILE_SESSIONS))
  const showChat = () => setMobilePane(MOBILE_CHAT)
  const providers = useProviders(workspaceScope)
  useEffect(() => {
    const preload = () => api.preloadSessionDefaults().catch(() => {})
    preload()
    window.addEventListener('focus', preload)
    return () => window.removeEventListener('focus', preload)
  }, [api])
  const [jobsCollapsed, setJobsCollapsed] = useState(false)
  const [sessionSearchQuery, setSessionSearchQuery] = useState('')
  const [kanbanOpen, setKanbanOpen] = useState(false)
  const [notesOpen, setNotesOpen] = useState(false)
  const [keypadOpen, setKeypadOpen] = useState(false)
  const [recordingOpen, setRecordingOpen] = useState(false)
  const briefing = useBriefing()
  const workspacePickerRef = useRef(null)
  const [workspaceShortcutRequest, setWorkspaceShortcutRequest] = useState(null)
  const searchingSessionId = sessionSearchQuery.trim().toLowerCase().startsWith('s_')

  useEffect(() => {
    const warnUnsaved = (event) => {
      if (!hasUnsavedEditorDrafts()) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warnUnsaved)
    return () => window.removeEventListener('beforeunload', warnUnsaved)
  }, [])

  useEffect(() => { setKanbanOpen(false) }, [activeWorkspaceId, url.href])

  const go = useCallback((workspaceId, sessionId, { replace = false, view: nextView, file: nextFile, term: nextTerm, sidebar: nextSidebar, councilId: nextCouncil, visionId: nextVision } = {}) => {
    const workspaceChanged = workspaceId !== activeWorkspaceId
    if ((workspaceChanged || (nextView !== undefined && nextView !== view)) && editorNavigationGuard.current && !editorNavigationGuard.current()) return false
    const fileParam = nextFile === undefined && workspaceChanged ? null : nextFile
    const termParam = nextTerm === undefined && workspaceChanged ? null : nextTerm
    const next = urlWithSelection(new URL(window.location.href), workspaceId, sessionId, nextView, fileParam, termParam, workspaceChanged ? null : nextCouncil, workspaceChanged ? null : nextVision)
    if (nextSidebar === true) next.searchParams.set('sidebar', '1')
    else if (nextSidebar === false || (nextView !== undefined && nextView !== view)) next.searchParams.delete('sidebar')
    navigate(next.href, { replace })
    return true
  }, [navigate, activeWorkspaceId, view])

  const onFileChange = useCallback((nextFile) => {
    go(activeWorkspaceId, activeId, { replace: true, file: nextFile || null })
  }, [go, activeWorkspaceId, activeId])

  useEffect(() => {
    const openNotification = url => {
      let target
      try { target = new URL(url) } catch { return }
      if (target.origin !== window.location.origin || target.pathname !== window.location.pathname) return
      const selection = selectionFromUrl(target)
      if (go(selection.workspaceId, selection.sessionId, { view: null, file: null, term: null })) showChat()
    }
    const openPush = event => {
      if (event.data?.type === 'harness-open-session') openNotification(event.data.url)
    }
    const openLocal = event => openNotification(event.detail)
    navigator.serviceWorker?.addEventListener('message', openPush)
    window.addEventListener('harness:open-completion', openLocal)
    return () => {
      navigator.serviceWorker?.removeEventListener('message', openPush)
      window.removeEventListener('harness:open-completion', openLocal)
    }
  }, [go])

  const onTermChange = useCallback((nextTerm) => {
    go(activeWorkspaceId, activeId, { replace: true, term: nextTerm || null })
  }, [go, activeWorkspaceId, activeId])

  const onTerminalWorkspace = useCallback((id, nextTerm) => {
    go(id, null, nextTerm === undefined ? {} : { replace: true, term: nextTerm })
  }, [go])

  const { workspaces, workspacesLoaded, available, putWorkspace, deleteWorkspace } = catalog

  const { toolSettings, transcriptFontSize, changeTranscriptFontSize, maxSubagentDepth, changeMaxSubagentDepth, ttsSpeed, changeTtsSpeed, ttsMode, changeTtsMode, ttsVoice, ttsSpeakerId, changeTtsSelection, ttsSelectionSaving, audioAutoSubmit, refreshAudioAutoSubmit, changeAudioAutoSubmit, audioAutoSubmitSaving, settingsError } = useTranscriptFontSize()
  const hotkeySettings = useHotkeys()
  const leaveSession = () => go(activeWorkspaceId, null, { replace: true })
  const {
    sessions,
    sessionsReadyFor,
    sessionsHaveArchived,
    sessionsFailed,
    showArchived,
    setShowArchived,
    archiveBusy,
    aiArchiveBusy,
    archiveNotice,
    pinBusy,
    pinError,
    loadSessions,
    addSession,
    renameSession,
    archiveSession,
    archiveSessions,
    aiArchiveSessions,
    pinSession,
  } = useWorkspaceSessions(activeWorkspaceId, activeId, leaveSession, searchingSessionId)
  const registry = useRegistry(activeWorkspaceId)
  const { runningJobs, jobsStatus, loadRunningJobs } = useRunningJobs(toolSettings.jobListLimit)

  useEffect(() => {
    if (!workspacesLoaded) return
    storeWorkspace(activeWorkspaceId)
  }, [workspacesLoaded, activeWorkspaceId])

  useEffect(() => {
    if (!workspacesLoaded) return
    if (activeWorkspaceId && workspaces.some((item) => item.id === activeWorkspaceId)) return
    // An absent remote may just be offline. Never silently move its work to another machine.
    if (activeWorkspaceId && api.machine && !available.includes(api.machine)) return
    const next = activeWorkspaceId && api.machine
      ? workspaces.find(item => item.machine === api.machine)?.id
      : workspaces[0]?.id || null
    if (next === undefined) return
    if (next === activeWorkspaceId) return
    go(next, null, { replace: true })
  }, [workspacesLoaded, workspaces, available, activeWorkspaceId, go, api])

  const emptySelection = useRef(null)
  useEffect(() => {
    if (!activeId || !activeWorkspaceId || sessionsReadyFor !== activeWorkspaceId) {
      emptySelection.current = null
      return
    }
    if (sessionsFailed) return
    const selected = sessions.find(item => item.id === activeId)
    if (selected) {
      if (selected.workspaceId && selected.workspaceId !== activeWorkspaceId) {
        go(selected.workspaceId, selected.id, { replace: true, view: null })
        return
      }
      emptySelection.current = selected.status === 'idle' && !selected.archived && !selected.composerStarted &&
        selected.totals?.tokens?.total === 0 ? activeId : null
      return
    }
    // A sweep can remove the selected blank chat. Keep the archive toggle off.
    if (emptySelection.current === activeId && !sessionsHaveArchived) {
      const draft = loadComposer(activeId, 'agent')
      if (!draft.prompt && !draft.attachments.length) {
        go(activeWorkspaceId, null, { replace: true })
        return
      }
    }
    // The list skips archived rows while the toggle is off; look there before leaving.
    if (!sessionsHaveArchived) {
      setShowArchived(true)
      return
    }
    go(activeWorkspaceId, null, { replace: true })
  }, [activeId, activeWorkspaceId, sessions, sessionsReadyFor, sessionsHaveArchived, sessionsFailed, setShowArchived, go])

  useEffect(() => {
    if (!workspacesLoaded || !activeWorkspaceId || sessionsReadyFor !== activeWorkspaceId) return
    prefetchWorkspaces(workspaces.map(item => item.id), activeWorkspaceId)
  }, [workspacesLoaded, workspaces, activeWorkspaceId, sessionsReadyFor])

  useEffect(() => {
    const timer = setInterval(() => {
      loadSessions()
      loadRunningJobs()
    }, 3000)
    return () => clearInterval(timer)
  }, [loadSessions, loadRunningJobs])

  const onWorkspaceCreated = (workspace) => {
    if (putWorkspace(workspace)) go(workspace.id, null)
  }

  const createdSessions = useRef(new Map())

  const onCreated = (session, { stay = false } = {}) => {
    if (session?.id && !session.sidebarOnly) {
      createdSessions.current.set(session.id, session)
      if (createdSessions.current.size > 32) {
        createdSessions.current.delete(createdSessions.current.keys().next().value)
      }
    }
    addSession(session)
    if (stay) return
    if (go(session.workspaceId || activeWorkspaceId, session.id, { view: null })) showChat()
  }

  const onSelectWorkspace = (id) => {
    go(id, null)
  }

  const openSession = (workspaceId, sessionId) => {
    if (go(workspaceId, sessionId, { view: null })) showChat()
  }

  const openCouncil = id => {
    if (go(activeWorkspaceId, activeId, { view: null, councilId: id })) showChat()
  }

  const onSelectJob = (job) => openSession(job.workspaceId || activeWorkspaceId, job.id)

  const workspace = workspaces.find((item) => item.id === activeWorkspaceId) || null
  const sessionsLoading = sessionsReadyFor !== activeWorkspaceId
  const sidebarSessions = useMemo(() => sessionsHaveArchived ? sessions : sessions.filter(session => !session.archived),
    [sessions, sessionsHaveArchived])
  const workspaceSessions = useMemo(() => (sessionsReadyFor === activeWorkspaceId
    || sessions.some(session => session.workspaceId === activeWorkspaceId))
    ? sessions.filter(session => session.workspaceId === activeWorkspaceId)
    : [], [sessions, sessionsReadyFor, activeWorkspaceId])
  const listedActiveSession = workspaceSessions.find((s) => s.id === activeId) || null
  const createdActiveSession = activeId ? createdSessions.current.get(activeId) || null : null
  const activeSession = listedActiveSession?.sidebarOnly && createdActiveSession
    ? { ...createdActiveSession, ...listedActiveSession, sidebarOnly: false }
    : (listedActiveSession || createdActiveSession)
  const runningCount = runningJobs.filter(isActiveJob).length
  const panelAllowed = (id) => registry.panels.some((panel) => panel.id === id && (!panel.needsWorkspace || workspace))
  const closePanel = (id) => go(activeWorkspaceId, activeId, { view: null, ...(PANEL_CLOSE_PARAMS[id] || {}) })

  const openPanel = (id, params = {}) => {
    const panel = registry.panels.find((item) => item.id === id)
    if (!panel || (panel.needsWorkspace && !workspace)) return
    if (id === 'kanban') {
      setKanbanOpen(true)
      return
    }
    if (panel.placement === 'main') {
      const open = view === id
      if (go(activeWorkspaceId, activeId, { view: open ? null : id }) && !open) showChat()
      return
    }
    const sidebar = toolSettings.inPageTools && SIDEBAR_TOOLS.includes(id)
    if (!go(activeWorkspaceId, activeId, { view: id, sidebar, ...(PANEL_OPEN_PARAMS[id] || {}), ...params })) return
    if (sidebar) {
      setJobsCollapsed(false)
      setMobilePane(MOBILE_JOBS)
    }
  }

  const openEditor = panelAllowed(EDITOR_PANEL)
    ? (path) => openPanel(EDITOR_PANEL, path ? { file: path } : {})
    : undefined
  const embedded = toolSettings.inPageTools && url.searchParams.get('sidebar') === '1' && SIDEBAR_TOOLS.includes(view)
  const expandPanel = () => go(activeWorkspaceId, activeId, { view, sidebar: false })

  const PANEL_COMPONENTS = createPanelComponents({
    workspaces,
    workspace,
    modes: registry.modes,
    workspaceId: activeWorkspaceId,
    visionId,
    onSelectVision: id => go(activeWorkspaceId, activeId, { replace: true, visionId: splitId(id).id || null }),
    providers,
    file,
    term,
    onFileChange,
    onTermChange,
    onTerminalWorkspace,
    onSelectWorkspace,
    onOpenSession: openSession,
    onOpenFile: openEditor,
    onCreated,
    closePanel,
    embedded,
    expandPanel,
    editorNavigationGuard,
  })
  const activePanel = registry.panels.find((panel) => panel.id === view && (!panel.needsWorkspace || workspace) && PANEL_COMPONENTS[panel.id]) || null
  const activeTool = activePanel && SIDEBAR_TOOLS.includes(activePanel.id) ? activePanel : null
  const sidebarTool = activeTool && embedded
  useEffect(() => {
    if (!sidebarTool) return
    setJobsCollapsed(false)
    setMobilePane(MOBILE_JOBS)
  }, [sidebarTool, view])

  const { error: hotkeyError, createChat } = useNewChatHotkey({
    enabled: hotkeySettings.ready,
    binding: hotkeySettings.hotkeys.newChat,
    workspace,
    providers,
    onCreated,
  })

  const openWorkspacePicker = (step = 0) => {
    if (workspacePickerRef.current) {
      workspacePickerRef.current.move(step)
      return
    }
    if (activePanel?.placement === 'page' && !go(activeWorkspaceId, activeId, { view: null })) return
    setMobilePane(MOBILE_SESSIONS)
    setWorkspaceShortcutRequest(request => ({ steps: (request?.steps ?? 0) + step }))
  }

  const navigationActions = {
    ...Object.fromEntries(registry.panels.filter(panel => !panel.needsWorkspace || workspace)
      .map(({ id }) => [id, () => openPanel(id)])),
    notes: () => setNotesOpen(true),
    workspace: workspaces.length ? openWorkspacePicker : undefined,
  }

  useNavigationHotkeys({
    enabled: hotkeySettings.ready,
    hotkeys: hotkeySettings.hotkeys,
    actions: navigationActions,
  })

  const openKeypad = () => setKeypadOpen(true)
  const chatDictationRef = useRef(null)
  const chatVisible = !mobile || mobilePane === MOBILE_CHAT
  const keypad = useKeypad([
    { id: 'keypad', label: 'Keypad', run: openKeypad },
    { id: 'newChat', label: 'New chat', run: workspace && (() => createChat()) },
    ...Object.values(DEFAULT_NEW_SESSION_HOTKEYS).map(providerId => {
      const provider = providers.find(item => item.id === providerId)
      return {
        id: `chat-${providerId}`,
        label: `New ${providerId[0].toUpperCase() + providerId.slice(1)}`,
        run: workspace && provider?.implemented && !provider.error && (() => createChat(providerId)),
      }
    }),
    ...HOTKEY_ACTIONS.filter(action => action.scope === 'nonInput')
      .map(({ id, label }) => ({ id, label, run: navigationActions[id] })),
    ...[
      { id: 'nextWorkspace', label: 'Next workspace', step: 1 },
      { id: 'previousWorkspace', label: 'Previous workspace', step: -1 },
    ].map(({ id, label, step }) => ({
      id,
      label,
      pickerRef: workspacePickerRef,
      repeat: true,
      run: workspaces.length ? () => openWorkspacePicker(step) : undefined,
    })),
    { id: 'briefing', label: 'Briefing', run: briefing.open },
    {
      id: 'chatDictation',
      label: 'Chat Record/Stop',
      canRun: event => chatVisible && chatDictationRef.current && allowsChatDictation(event),
      run: () => chatDictationRef.current(),
    },
    { id: 'dictate', label: 'Dictate', run: () => setRecordingOpen(true) },
    ...registry.panels.filter(panel => !HOTKEY_ACTIONS.some(action => action.id === panel.id))
      .map(({ id, label }) => ({ id: `panel-${id}`, label, run: navigationActions[id] })),
  ])

  const sidebar = (
    <SessionsSidebar
      devId="hr5r1c6"
      workspaces={workspaces}
      workspace={workspace}
      sessions={sidebarSessions}
      sessionsLoading={sessionsLoading}
      sessionsFailed={sessionsFailed}
      searchQuery={sessionSearchQuery}
      onSearchQueryChange={setSessionSearchQuery}
      showArchived={showArchived}
      onShowArchived={(value) => {
        setShowArchived(value)
        if (!value && !sessionsFailed && activeSession?.archived) go(activeWorkspaceId, null, { replace: true })
      }}
      onArchive={archiveSession}
      onArchiveSessions={archiveSessions}
      onAiArchiveSessions={aiArchiveSessions}
      aiArchiveBusy={aiArchiveBusy}
      archiveBusy={archiveBusy}
      archiveNotice={archiveNotice}
      onPin={pinSession}
      pinBusy={pinBusy}
      pinError={pinError}
      providers={providers}
      activeId={councilId ? null : activeId}
      activeCouncilId={councilId}
      onOpenCouncil={openCouncil}
      onSelectWorkspace={onSelectWorkspace}
      onSelect={(id, workspaceId = activeWorkspaceId, { revealParent } = {}) => {
        if (!go(workspaceId, id, { view: null })) return
        if (revealParent || workspaceId !== activeWorkspaceId) setSessionSearchQuery('')
        showChat()
      }}
      onRename={renameSession}
      onWorkspaceCreated={onWorkspaceCreated}
      onWorkspaceUpdated={putWorkspace}
      onDeleteWorkspace={deleteWorkspace}
      onCreated={onCreated}
      panels={registry.panels}
      view={activePanel ? view : null}
      onOpenPanel={openPanel}
      transcriptFontSize={transcriptFontSize}
      onTranscriptFontSize={changeTranscriptFontSize}
      maxSubagentDepth={maxSubagentDepth}
      onMaxSubagentDepth={changeMaxSubagentDepth}
      ttsSpeed={ttsSpeed}
      onTtsSpeed={changeTtsSpeed}
      ttsMode={ttsMode}
      onTtsMode={changeTtsMode}
      ttsVoice={ttsVoice}
      ttsSpeakerId={ttsSpeakerId}
      onTtsSelection={changeTtsSelection}
      ttsSelectionSaving={ttsSelectionSaving}
      audioAutoSubmit={audioAutoSubmit}
      onAudioAutoSubmit={changeAudioAutoSubmit}
      audioAutoSubmitSaving={audioAutoSubmitSaving}
      settingsError={settingsError}
      toolSettings={toolSettings}
      hotkeySettings={hotkeySettings}
      onOpenKeypad={openKeypad}
      workspacePickerRef={workspacePickerRef}
      workspaceShortcutRequest={workspaceShortcutRequest}
      onWorkspaceShortcutOpened={() => setWorkspaceShortcutRequest(null)}
      onOpenNotes={() => setNotesOpen(true)}
      onOpenBriefing={briefing.open}
      onOpenRecording={() => setRecordingOpen(true)}
    />
  )

  const mainPane = (
    <main className="app__main">
      {activePanel?.placement === 'main' ? (
        PANEL_COMPONENTS[activePanel.id]()
      ) : councilId && activeWorkspaceId ? (
        <CouncilRunView
          key={`${activeWorkspaceId}:${councilId}`}
          councilId={councilId}
          workspaceId={activeWorkspaceId}
          sessions={workspaceSessions}
          onOpenCouncil={openCouncil}
          onNewCouncil={panelAllowed('council') ? () => openPanel('council') : undefined}
          onOpenSession={openSession}
          onClose={() => {
            go(activeWorkspaceId, activeId, { view: null })
            if (!activeId) setMobilePane(MOBILE_SESSIONS)
          }}
        />
      ) : activeId ? (
        <ErrorBoundary
          key={activeId}
          title="This session could not be displayed"
          actions={(retry) => (
            <>
              <Button variant="primary" size="sm" onClick={retry}>Retry</Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  resetSessionState(activeId)
                  retry()
                }}
                title="Discards this session's unsent draft and pending submission in this tab"
              >
                Reset saved composer state and retry
              </Button>
            </>
          )}
        >
        <SessionView
          key={activeId}
          devId="hr2f3k7"
          sessionId={activeId}
          initialSession={activeSession}
          onOpenFile={openEditor}
          providers={providers}
          workspaces={workspaces}
          modes={registry.modes}
          sessions={workspaceSessions}
          onCreated={onCreated}
          transcriptFontSize={transcriptFontSize}
          audioAutoSubmit={audioAutoSubmit}
          refreshAudioAutoSubmit={refreshAudioAutoSubmit}
          dictationRef={chatDictationRef}
          dictationHotkey={hotkeySettings.ready && chatVisible ? hotkeySettings.hotkeys.chatDictation : null}
          onChanged={() => {
            loadSessions()
            loadRunningJobs()
          }}
        />
        </ErrorBoundary>
      ) : (
        <AppPlaceholder
          workspace={workspace}
          workspaces={workspaces}
          sessions={workspaceSessions}
          sessionsLoading={sessionsLoading}
          sessionsFailed={sessionsFailed}
          providers={providers}
          modes={registry.modes.filter((mode) => onSurface(mode, SESSION_SURFACE))}
          onCreated={onCreated}
          onWorkspaceCreated={onWorkspaceCreated}
          onOpenEditor={openEditor && (() => openEditor())}
        />
      )}
    </main>
  )

  const jobsNav = sidebarTool ? <PanelSlot host={toolHost} /> : (
    <RunningJobsNav
      devId="hr3v8p2"
      jobs={runningJobs}
      jobsStatus={jobsStatus}
      workspaces={workspaces}
      activeId={councilId ? null : activeId}
      onSelect={onSelectJob}
      collapsed={mobile ? false : jobsCollapsed}
      onCollapsedChange={setJobsCollapsed}
      terminal={!activeTool && workspace ? <WorkspaceTerminal key={`${workspace.id}:${workspace.cwd}`} workspace={workspace} /> : null}
    />
  )

  return (
    <>
      <DevScope id="hr7k2m9" state={{ workspace: activeWorkspaceId, session: activeId, view: activePanel ? view : councilId ? 'council-run' : 'sessions', file, term, running: runningCount, mobile }}>
        <div className="app__alerts">
          {hotkeyError && <p className="hint hint--error" role="alert">{hotkeyError}</p>}
          {registry.pluginErrors.map((plugin) => (
            <p key={`${plugin.scope}:${plugin.name}`} className="hint hint--error" role="alert" title={`${plugin.file || plugin.name}\n${plugin.error}`}>
              Plugin {plugin.name} did not load: {plugin.error.split('\n')[0]}
            </p>
          ))}
        </div>
        {activeTool && !sidebarTool ? (
          <PanelSlot host={toolHost} fullPage />
        ) : activePanel?.placement === 'page' && !sidebarTool ? (
          PANEL_COMPONENTS[activePanel.id]()
        ) : mobile ? (
          <MobileLayout
            pane={mobilePane}
            onPane={setMobilePane}
            sidebar={sidebar}
            main={mainPane}
            jobs={jobsNav}
            runningCount={runningCount}
            jobsLabel={sidebarTool ? { editor: 'Editor', terminal: 'Terminal', git: 'Git' }[view] : 'Jobs'}
          />
        ) : (
          <DesktopLayout sidebar={sidebar} main={mainPane} jobs={jobsNav} jobsCollapsed={!sidebarTool && jobsCollapsed} />
        )}
        {activeTool && createPortal(PANEL_COMPONENTS[activeTool.id](), toolHost)}
        <PopupDisplay devId="kp9v3az" contentDevId="68m2tc5" closeDevId="1my7ezo" backdropDevId="kul40zc"
          isOpen={keypadOpen} close={() => setKeypadOpen(false)} lockScroll panelClassName="keypad-panel sidebar__toolbar-popup">
          <KeypadSettings {...keypad} hotkeys={hotkeySettings.hotkeys} />
        </PopupDisplay>
        <PopupDisplay devId="yxkyepe" contentDevId="5upn4zc" isOpen={notesOpen} close={() => setNotesOpen(false)} panelClassName="notepad-panel sidebar__toolbar-popup">
          <Notepad devId="x72v4pe" />
        </PopupDisplay>
        <PopupDisplay devId="vcdrfva" contentDevId="bjuewcf" isOpen={recordingOpen} close={() => setRecordingOpen(false)} lockScroll panelClassName="session-recording__popup sidebar__toolbar-popup">
          <SpeechCommandPage key={activeWorkspaceId} embedded workspaceId={activeWorkspaceId} machine={api.machine} onNavigate={href => {
            const target = new URL(href, window.location.origin)
            const selection = selectionFromUrl(target)
            if (selection.view === 'kanban') {
              if (editorNavigationGuard.current && !editorNavigationGuard.current()) return false
              navigate(target.href)
              setRecordingOpen(false)
              return true
            }
            if (!go(selection.workspaceId, selection.sessionId, { view: null })) return false
            showChat()
            setRecordingOpen(false)
            return true
          }} />
        </PopupDisplay>
        <PopupDisplay devId="b8r2f6g" contentDevId="nqqz9a5" isOpen={briefing.isOpen} close={briefing.close} showClose={false} lockScroll panelClassName="briefing__popup sidebar__toolbar-popup">
          <Briefing briefing={briefing} onOpenSession={(workspaceId, sessionId) => {
            briefing.close()
            openSession(workspaceId, sessionId)
          }} />
        </PopupDisplay>
        <PopupDisplay devId="it3fzwx" contentDevId="8rkeenj" isOpen={kanbanOpen} close={() => setKanbanOpen(false)} closeOnEscape={false} showClose={false} lockScroll panelClassName="kanban__popup sidebar__toolbar-popup">
          <KanbanView key={activeWorkspaceId || 'no-workspace'} devId="wkboard" scoped workspace={workspace} workspaces={workspaces} providers={providers} onCreated={onCreated} onOpenSession={openSession} onBack={() => setKanbanOpen(false)} />
        </PopupDisplay>
      </DevScope>
    </>
  )
}

export default App
