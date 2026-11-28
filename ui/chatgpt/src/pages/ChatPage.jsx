import ChatWorkspace from '../components/ChatWorkspace.jsx'

const ChatPage = ({ auth, setAuth, workspaceId, defaultsVersion, onBusy }) => {
  return <ChatWorkspace auth={auth} setAuth={setAuth} workspaceId={workspaceId} defaultsVersion={defaultsVersion} onBusy={onBusy} />
}

export default ChatPage
