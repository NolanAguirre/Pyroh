import { useEffect, useState } from 'react'
import { Button, createHarnessPlugin, DevInspector, DevScope, TabsDisplay, TabList, Tab } from 'component-library'
import ChatPage from './pages/ChatPage.jsx'
import FilesPage from './pages/FilesPage.jsx'
import SettingsPage from './pages/SettingsPage.jsx'
import WorkspacePicker from './components/WorkspacePicker.jsx'
import createChatApi from './common/chatApi.js'
import { ICONS } from '../../harness/src/components/Sidebar/icons.jsx'

const HARNESS_WORKSPACE = { name: 'harness', cwdPatterns: [/\/harness\/?$/], label: 'harness' }
const harnessPlugin = createHarnessPlugin({ speech: true, baseUrl: '/harness/api', workspace: HARNESS_WORKSPACE })
const api = createChatApi()
const TABS = ['chat', 'files', 'settings']

const AccountWorkspace = ({ auth, setAuth }) => {
  const accountId = auth?.authenticated ? auth.account?.id : null
  const [tab, setTab] = useState('chat')
  const [workspaceId, setWorkspaceId] = useState(null)
  const [chatBusy, setChatBusy] = useState(false)
  const [workspaceBusy, setWorkspaceBusy] = useState(false)
  const [ready, setReady] = useState(!accountId)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)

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

  return (
    <div className="chatgpt__shell column">
      <DevScope id="0ch1lkg" state={{ tab, workspaceId: workspaceId || '', chatBusy, workspaceBusy }}>
        <header className="chatgpt__header row">
          <TabsDisplay index={TABS.indexOf(tab)} select={index => setTab(TABS[index])}>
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
          {accountId && ready && <WorkspacePicker devId="5v41utr" accountId={accountId} workspaceId={workspaceId} onSelect={setWorkspaceId} disabled={chatBusy} onBusy={setWorkspaceBusy} />}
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
          <ChatPage key={workspaceId || '_default'} auth={auth} setAuth={setAuth} workspaceId={workspaceId} workspaceBusy={workspaceBusy} onBusy={setChatBusy} />
        </div>
        <div className="chatgpt__pane" hidden={tab !== 'files'}>
          <FilesPage active={tab === 'files'} accountId={accountId} workspaceId={workspaceId} />
        </div>
      </>}
      {tab === 'settings' && <div className="chatgpt__pane chatgpt__pane--settings"><SettingsPage accountId={accountId} /></div>}
    </div>
  )
}

const App = () => {
  const [auth, setAuth] = useState(null)
  const accountId = auth?.authenticated ? auth.account?.id : null

  return (
    <DevInspector enabled={import.meta.env.DEV} forms={harnessPlugin.forms} views={harnessPlugin.views}>
      <AccountWorkspace key={accountId || 'signed-out'} auth={auth} setAuth={setAuth} />
    </DevInspector>
  )
}

export default App
