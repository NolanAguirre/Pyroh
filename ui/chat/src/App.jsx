import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, createHarnessPlugin, DevInspector, DevScope } from 'component-library'
import ChatPage from './pages/ChatPage.jsx'
import FilesPage from './pages/FilesPage.jsx'
import SettingsPage from './pages/SettingsPage.jsx'
import SpeechCommandPage from './pages/SpeechCommandPage.jsx'
import WorkspacePicker from './components/WorkspacePicker.jsx'
import { at } from '../../harness/src/common/serviceRoutes'
import { chatMachine, voiceBase } from './common/chatRoutes'
import createChatApi from './common/chatApi.js'
import NavigationMenu from './common/NavigationMenu.jsx'
import { readChatSelection, writeChatSelection } from './common/chatSelection.js'

const HARNESS_WORKSPACE = { name: 'harness', cwdPatterns: [/\/harness\/?$/], label: 'harness' }
const harnessPlugin = createHarnessPlugin({ baseUrl: at(chatMachine, '/api'), voiceBaseUrl: voiceBase(chatMachine), workspace: HARNESS_WORKSPACE, uiName: 'Chat' })
const api = createChatApi()
const ROUTE_BASE = '/chat'
const TABS = ['chat', 'files', 'settings']

const tabFromPath = pathname => {
  const path = pathname.replace(/\/+$/, '') || '/'
  if (path === ROUTE_BASE) return 'chat'
  const prefix = `${ROUTE_BASE}/`
  if (!path.startsWith(prefix)) return 'chat'
  const name = path.slice(prefix.length).split('/')[0]
  return TABS.includes(name) ? name : 'chat'
}

const tabUrl = tab => `${ROUTE_BASE}/${tab}${window.location.search}${window.location.hash}`

const AccountWorkspace = ({ auth, setAuth }) => {
  const accountId = auth?.authenticated ? auth.account?.id : null
  const [tab, setTab] = useState(() => tabFromPath(window.location.pathname))
  const [menuOpen, setMenuOpen] = useState(false)
  const [navigationTarget, setNavigationTarget] = useState(null)
  const [selectionTarget, setSelectionTarget] = useState(null)
  const workspaceId = selectionTarget?.workspaceId || null
  const currentSelection = useRef(null)
  const selectionVersion = useRef(0)
  const [chatBusy, setChatBusy] = useState(false)
  const [defaultsVersion, setDefaultsVersion] = useState(0)
  const [ready, setReady] = useState(!accountId)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [modelCatalog, setModelCatalog] = useState(null)
  const connectionRequests = useRef(null)
  const fileNavigationGuard = useRef(null)
  const beforeAccountChange = useCallback(() => fileNavigationGuard.current?.() ?? true, [])

  const applySelection = next => {
    currentSelection.current = next
    setSelectionTarget(next)
    writeChatSelection(accountId, next)
  }

  const rememberChat = useCallback(chatId => {
    const next = { workspaceId, chatId: chatId || null }
    currentSelection.current = next
    writeChatSelection(accountId, next)
  }, [accountId, workspaceId])

  useEffect(() => {
    const controller = new AbortController()
    connectionRequests.current = controller
    return () => controller.abort()
  }, [accountId])

  const refreshConnection = async () => {
    const signal = connectionRequests.current.signal
    const [session, catalog] = await Promise.allSettled([
      api.get('/auth', { signal }),
      api.get('/models', { signal }),
    ])
    if (signal.aborted) throw new Error('The selected account changed. Refresh again.')
    if (session.status === 'rejected') throw session.reason
    if (session.value.account?.id !== accountId) throw new Error('The selected account changed. Reload the page.')
    setAuth(session.value)
    if (catalog.status === 'rejected') {
      setModelCatalog([])
      throw catalog.reason
    }
    setModelCatalog(catalog.value.models)
    return catalog.value.models
  }

  useEffect(() => {
    if (!accountId) return
    const controller = new AbortController()
    const version = ++selectionVersion.current
    const load = async () => {
      setError('')
      try {
        const [result, available] = await Promise.all([
          api.get(`/settings?account_id=${encodeURIComponent(accountId)}`, { signal: controller.signal }),
          api.get(`/workspaces?account_id=${encodeURIComponent(accountId)}`, { signal: controller.signal }),
        ])
        if (controller.signal.aborted || version !== selectionVersion.current) return
        if (result.account_id !== accountId) throw new Error('The selected account changed. Reload the page.')
        const restored = readChatSelection(accountId)
        const next = { ...restored, workspaceId: restored.workspaceId === undefined ? result.settings.default_workspace_id || null : restored.workspaceId }
        if (next.workspaceId && !available.workspaces.some(workspace => workspace.id === next.workspaceId)) {
          next.workspaceId = null
          next.chatId = null
        }
        applySelection(next)
        setReady(true)
      } catch (failure) {
        if (!controller.signal.aborted && version === selectionVersion.current) setError(failure.message)
      }
    }
    load()
    return () => controller.abort()
  }, [accountId, reload])

  useEffect(() => {
    const apply = () => {
      setTab(tabFromPath(window.location.pathname))
      setMenuOpen(false)
      if (!accountId) return
      const nextSelection = readChatSelection(accountId)
      const current = currentSelection.current
      if (nextSelection.workspaceId !== current?.workspaceId || nextSelection.chatId !== current?.chatId) {
        selectionVersion.current += 1
        setReload(value => value + 1)
      }
    }
    const current = window.location.pathname.replace(/\/+$/, '') || '/'
    const next = `${ROUTE_BASE}/${tabFromPath(window.location.pathname)}`
    if (current !== next) window.history.replaceState(window.history.state, '', tabUrl(tabFromPath(window.location.pathname)))
    window.addEventListener('popstate', apply)
    return () => window.removeEventListener('popstate', apply)
  }, [accountId])

  const selectTab = next => {
    if (next !== tab && !beforeAccountChange()) return false
    setTab(next)
    setMenuOpen(false)
    const current = window.location.pathname.replace(/\/+$/, '') || '/'
    if (current !== `${ROUTE_BASE}/${next}`) window.history.pushState(null, '', tabUrl(next))
    return true
  }

  const selectWorkspace = next => {
    if (next === workspaceId || chatBusy || !beforeAccountChange()) return
    selectionVersion.current += 1
    applySelection({ workspaceId: next, chatId: null })
  }

  return (
    <div className="chatgpt__shell column">
      <DevScope id="0ch1lkg" state={{ tab, workspaceId: workspaceId || '', chatBusy }}>
        <header className="chatgpt__header row">
          <NavigationMenu devId="4zs3lte" open={menuOpen} onOpen={() => setMenuOpen(true)} onClose={() => setMenuOpen(false)}>
            <nav className="navigation-menu__links row" aria-label="Workspace navigation">
              {TABS.map(name => <DevScope id="mwyxuim" key={name} state={{ tabId: name, active: tab === name }}><a className="navigation-menu__link" href={tabUrl(name)} aria-current={tab === name ? 'page' : undefined} onClick={event => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                selectTab(name)
              }}>{name === 'chat' ? 'Chat' : name === 'files' ? 'Files' : 'Settings'}</a></DevScope>)}
            </nav>
            {accountId && ready && <WorkspacePicker devId="5v41utr" accountId={accountId} workspaceId={workspaceId} onWorkspaceChange={selectWorkspace} disabled={chatBusy} />}
            <div className="navigation-menu__chats" ref={setNavigationTarget} />
            {!ready && <p className="chatgpt__hint" role="status">Chats will be available when the workspace finishes loading.</p>}
          </NavigationMenu>
          <div className="chatgpt__header-title row">
            <strong>Chat</strong>
            <span>{tab === 'chat' ? 'Chat' : tab === 'files' ? 'Files' : 'Settings'}</span>
          </div>
        </header>
      </DevScope>
      {!ready && tab !== 'settings' && (
        <div className="chatgpt-settings column">
          {error ? <>
            <p className="chatgpt-settings__error" role="alert">{error}</p>
            <Button type="button" variant="secondary" onClick={() => setReload(current => current + 1)}>Retry loading default workspace</Button>
          </> : <p role="status">Loading default workspace…</p>}
        </div>
      )}
      {ready && <>
        <div className="chatgpt__pane" hidden={tab !== 'chat'}>
          <ChatPage chatSelection={selectionTarget} onChatChange={rememberChat} auth={auth} setAuth={setAuth} modelCatalog={modelCatalog} workspaceId={workspaceId} defaultsVersion={defaultsVersion} onBusy={setChatBusy} beforeAccountChange={beforeAccountChange} navigationTarget={navigationTarget} onSelectChat={() => selectTab('chat')} />
        </div>
        <div className="chatgpt__pane" hidden={tab !== 'files'}>
          <FilesPage active={tab === 'files'} accountId={accountId} workspaceId={workspaceId} navigationGuard={fileNavigationGuard} />
        </div>
      </>}
      {tab === 'settings' && <div className="chatgpt__pane chatgpt__pane--settings"><SettingsPage accountId={accountId} auth={auth} modelCatalog={modelCatalog} onRefreshConnection={refreshConnection} workspaceId={workspaceId} onDefaultsSaved={() => setDefaultsVersion(current => current + 1)} /></div>}
    </div>
  )
}

const App = () => {
  const [auth, setAuth] = useState(null)
  const [speechCommands] = useState(() => new URLSearchParams(window.location.search).get('speech') === 'commands')
  const accountId = auth?.authenticated ? auth.account?.id : null

  return (
    <DevInspector enabled={import.meta.env.DEV} forms={harnessPlugin.forms} views={harnessPlugin.views}>
      {speechCommands ? <SpeechCommandPage /> : <AccountWorkspace key={accountId || 'signed-out'} auth={auth} setAuth={setAuth} />}
    </DevInspector>
  )
}

export default App
