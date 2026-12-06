import './ChatAction.css'

const ChatAction = ({ icon, children }) => {
  return (
    <span className="chat-action">
      {icon}
      {children ? <span className="chat-action__label">{children}</span> : null}
    </span>
  )
}

export default ChatAction
