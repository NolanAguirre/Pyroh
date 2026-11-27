import { useState } from 'react'
import { createHarnessPlugin, DevInspector, DevScope } from 'component-library'
import ChatPage from './pages/ChatPage.jsx'
import FilesPage from './pages/FilesPage.jsx'
import Tabs from './common/Tabs.jsx'
import WorkspacePicker from './components/WorkspacePicker.jsx'

const HARNESS_WORKSPACE = { name: 'harness', cwdPatterns: [/\/harness\/?$/], label: 'harness' }
const harnessPlugin = createHarnessPlugin({ speech: true, baseUrl: '/harness/api', workspace: HARNESS_WORKSPACE })

const TABS = [
  { id: 'chat', label: 'Chat' },
  { id: 'files', label: 'Files' },
]

const AccountWorkspace = ({ auth, setAuth }) => {
  const [tab, setTab] = useState('chat')
  const [workspaceId, setWorkspaceId] = useState(null)
  const [chatBusy, setChatBusy] = useState(false)
  const [workspaceBusy, setWorkspaceBusy] = useState(false)
  const accountId = auth?.authenticated ? auth.account?.id : null

  return (
    <div className="chatgpt__shell column">
      <DevScope id="0ch1lkg" state={{ tab, workspaceId: workspaceId || '', chatBusy, workspaceBusy }}>
        <header className="chatgpt__header row">
          <Tabs devId="wwev06a" tabs={TABS} active={tab} onSelect={setTab} />
          {accountId && <WorkspacePicker devId="5v41utr" workspaceId={workspaceId} onSelect={setWorkspaceId} disabled={chatBusy} onBusy={setWorkspaceBusy} />}
        </header>
      </DevScope>
      <div className="chatgpt__pane" hidden={tab !== 'chat'}>
        <ChatPage key={workspaceId || '_default'} auth={auth} setAuth={setAuth} workspaceId={workspaceId} workspaceBusy={workspaceBusy} onBusy={setChatBusy} />
      </div>
      <div className="chatgpt__pane" hidden={tab !== 'files'}>
        <FilesPage active={tab === 'files'} accountId={accountId} workspaceId={workspaceId} />
      </div>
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
