import ChatWorkspace from '../components/ChatWorkspace.jsx'

const ChatPage = ({ auth, setAuth, workspaceId, workspaceBusy, onBusy }) => {
  return <ChatWorkspace auth={auth} setAuth={setAuth} workspaceId={workspaceId} workspaceBusy={workspaceBusy} onBusy={onBusy} />
}

export default ChatPage
