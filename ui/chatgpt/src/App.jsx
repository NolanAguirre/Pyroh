import { useState } from 'react'
import { createHarnessPlugin, DevInspector } from 'component-library'
import ChatPage from './pages/ChatPage.jsx'
import FilesPage from './pages/FilesPage.jsx'
import Tabs from './common/Tabs.jsx'

const HARNESS_WORKSPACE = { name: 'harness', cwdPatterns: [/\/harness\/?$/], label: 'harness' }
const harnessPlugin = createHarnessPlugin({ speech: true, baseUrl: '/harness/api', workspace: HARNESS_WORKSPACE })

const TABS = [
  { id: 'chat', label: 'Chat' },
  { id: 'files', label: 'Files' },
]

const App = () => {
  const [tab, setTab] = useState('chat')
  const [auth, setAuth] = useState(null)

  return (
    <DevInspector enabled={import.meta.env.DEV} forms={harnessPlugin.forms} views={harnessPlugin.views}>
      <div className="chatgpt__shell column">
        <Tabs devId="wwev06a" tabs={TABS} active={tab} onSelect={setTab} />
        <div className="chatgpt__pane" hidden={tab !== 'chat'}>
          <ChatPage auth={auth} setAuth={setAuth} />
        </div>
        <div className="chatgpt__pane" hidden={tab !== 'files'}>
          <FilesPage active={tab === 'files'} accountId={auth?.account?.id} />
        </div>
      </div>
    </DevInspector>
  )
}

export default App
