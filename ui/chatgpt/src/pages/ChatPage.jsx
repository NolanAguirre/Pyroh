import ChatWorkspace from '../components/ChatWorkspace.jsx'

const ChatPage = ({ auth, setAuth, workspaceId, defaultsVersion, onBusy, beforeAccountChange }) => {
  return <ChatWorkspace auth={auth} setAuth={setAuth} workspaceId={workspaceId} defaultsVersion={defaultsVersion} onBusy={onBusy} beforeAccountChange={beforeAccountChange} />
}

export default ChatPage
