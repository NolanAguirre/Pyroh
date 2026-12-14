import ChatWorkspace from '../components/ChatWorkspace.jsx'

const ChatPage = ({ chatSelection, onChatChange, auth, setAuth, modelCatalog, workspaceId, defaultsVersion, onBusy, beforeAccountChange, navigationTarget, onSelectChat }) => {
  return <ChatWorkspace chatSelection={chatSelection} onChatChange={onChatChange} auth={auth} setAuth={setAuth} modelCatalog={modelCatalog} workspaceId={workspaceId} defaultsVersion={defaultsVersion} onBusy={onBusy} beforeAccountChange={beforeAccountChange} navigationTarget={navigationTarget} onSelectChat={onSelectChat} />
}

export default ChatPage
