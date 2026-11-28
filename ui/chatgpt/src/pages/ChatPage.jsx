import ChatWorkspace from '../components/ChatWorkspace.jsx'

const ChatPage = ({ auth, setAuth, workspaceId, onBusy }) => {
  return <ChatWorkspace auth={auth} setAuth={setAuth} workspaceId={workspaceId} onBusy={onBusy} />
}

export default ChatPage
