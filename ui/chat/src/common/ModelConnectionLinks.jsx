import { API_KEY_PROVIDERS } from './chatDefaults.js'

const ModelConnectionLinks = () => {
  return (
    <>
      {Object.entries(API_KEY_PROVIDERS).map(([provider, { name }]) => (
        <span key={provider}><a href={`#${provider}`}>{name}</a>, </span>
      ))}
      <a href="#claude-connection">Claude Code</a> or your ChatGPT plan
    </>
  )
}

export default ModelConnectionLinks
