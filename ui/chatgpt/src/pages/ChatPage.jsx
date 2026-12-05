import ChatWorkspace from '../components/ChatWorkspace.jsx'

const ChatPage = ({ auth, setAuth, modelCatalog, workspaceId, defaultsVersion, onBusy, beforeAccountChange }) => {
  return <ChatWorkspace auth={auth} setAuth={setAuth} modelCatalog={modelCatalog} workspaceId={workspaceId} defaultsVersion={defaultsVersion} onBusy={onBusy} beforeAccountChange={beforeAccountChange} />
}

export default ChatPage
