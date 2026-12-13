import ChatWorkspace from '../components/ChatWorkspace.jsx'

const ChatPage = ({ auth, setAuth, modelCatalog, workspaceId, defaultsVersion, onBusy, beforeAccountChange, navigationTarget, onSelectChat, onSelectWorkspace }) => {
  return <ChatWorkspace auth={auth} setAuth={setAuth} modelCatalog={modelCatalog} workspaceId={workspaceId} defaultsVersion={defaultsVersion} onBusy={onBusy} beforeAccountChange={beforeAccountChange} navigationTarget={navigationTarget} onSelectChat={onSelectChat} onSelectWorkspace={onSelectWorkspace} />
}

export default ChatPage
