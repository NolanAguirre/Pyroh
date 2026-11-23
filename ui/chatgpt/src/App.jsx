import { createHarnessPlugin, DevInspector } from 'component-library'
import ChatPage from './pages/ChatPage.jsx'

const HARNESS_WORKSPACE = { name: 'harness', cwdPatterns: [/\/harness\/?$/], label: 'harness' }
const harnessPlugin = createHarnessPlugin({ baseUrl: '/harness/api', workspace: HARNESS_WORKSPACE })

const App = () => {
  return (
    <DevInspector enabled={import.meta.env.DEV} forms={harnessPlugin.forms} views={harnessPlugin.views}>
      <ChatPage />
    </DevInspector>
  )
}

export default App
