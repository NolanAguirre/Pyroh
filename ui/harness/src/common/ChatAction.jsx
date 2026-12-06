import './ChatAction.css'

const ChatAction = ({ icon, children }) => {
  return (
    <span className="chat-action">
      {icon}
      <span className="chat-action__label">{children}</span>
    </span>
  )
}

export default ChatAction
