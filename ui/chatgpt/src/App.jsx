import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, createHarnessPlugin, DevInspector, DevScope, TabsDisplay, TabList, Tab } from 'component-library'
import ChatPage from './pages/ChatPage.jsx'
import FilesPage from './pages/FilesPage.jsx'
import SettingsPage from './pages/SettingsPage.jsx'
import SpeechCommandPage from './pages/SpeechCommandPage.jsx'
import WorkspacePicker from './components/WorkspacePicker.jsx'
import createChatApi from './common/chatApi.js'
import { ICONS } from '../../harness/src/components/Sidebar/icons.jsx'

const HARNESS_WORKSPACE = { name: 'harness', cwdPatterns: [/\/harness\/?$/], label: 'harness' }
const harnessPlugin = createHarnessPlugin({ speech: { tts: true }, baseUrl: '/harness/api', workspace: HARNESS_WORKSPACE })
const api = createChatApi()
const ROUTE_BASE = '/chatgpt'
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
  const [workspaceId, setWorkspaceId] = useState(null)
  const [chatBusy, setChatBusy] = useState(false)
  const [defaultsVersion, setDefaultsVersion] = useState(0)
  const [ready, setReady] = useState(!accountId)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [modelCatalog, setModelCatalog] = useState(null)
  const connectionRequests = useRef(null)
  const fileNavigationGuard = useRef(null)
  const beforeAccountChange = useCallback(() => fileNavigationGuard.current?.() ?? true, [])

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

  const selectWorkspace = next => {
    if (next === workspaceId || !beforeAccountChange()) return
    setWorkspaceId(next)
  }

  useEffect(() => {
    if (!accountId) return
    const controller = new AbortController()
    const load = async () => {
      setError('')
      try {
        const result = await api.get(`/settings?account_id=${encodeURIComponent(accountId)}`, { signal: controller.signal })
        if (controller.signal.aborted) return
        if (result.account_id !== accountId) throw new Error('The selected account changed. Reload the page.')
        setWorkspaceId(result.settings.default_workspace_id)
        setReady(true)
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure.message)
      }
    }
    load()
    return () => controller.abort()
  }, [accountId, reload])

  useEffect(() => {
    const apply = () => setTab(tabFromPath(window.location.pathname))
    const current = window.location.pathname.replace(/\/+$/, '') || '/'
    const next = `${ROUTE_BASE}/${tabFromPath(window.location.pathname)}`
    if (current !== next) window.history.replaceState(null, '', tabUrl(tabFromPath(window.location.pathname)))
    window.addEventListener('popstate', apply)
    return () => window.removeEventListener('popstate', apply)
  }, [])

  const selectTab = index => {
    const next = TABS[index] || 'chat'
    setTab(next)
    const current = window.location.pathname.replace(/\/+$/, '') || '/'
    if (current !== `${ROUTE_BASE}/${next}`) window.history.pushState(null, '', tabUrl(next))
  }

  return (
    <div className="chatgpt__shell column">
      <DevScope id="0ch1lkg" state={{ tab, workspaceId: workspaceId || '', chatBusy }}>
        <header className="chatgpt__header row">
          <TabsDisplay index={TABS.indexOf(tab)} select={selectTab}>
            <TabList>
              <Tab>Chat</Tab>
              <Tab>Files</Tab>
              <Tab>
                <span className="chatgpt-settings__tab row">
                  <svg className="chatgpt-settings__icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS.settings} /></svg>
                  <span>Settings</span>
                </span>
              </Tab>
            </TabList>
          </TabsDisplay>
          {accountId && ready && <WorkspacePicker devId="5v41utr" accountId={accountId} workspaceId={workspaceId} onSelect={selectWorkspace} disabled={chatBusy} />}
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
          <ChatPage auth={auth} setAuth={setAuth} modelCatalog={modelCatalog} workspaceId={workspaceId} defaultsVersion={defaultsVersion} onBusy={setChatBusy} beforeAccountChange={beforeAccountChange} />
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
