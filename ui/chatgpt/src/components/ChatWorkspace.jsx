import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import createChatApi from '../common/chatApi.js'
import Composer from '../common/Composer.jsx'
import Transcript from '../common/Transcript.jsx'

const api = createChatApi()

const ChatWorkspace = () => {
  const [auth, setAuth] = useState(null)
  const [models, setModels] = useState([])
  const [model, setModel] = useState('')
  const [conversations, setConversations] = useState([])
  const [conversation, setConversation] = useState(null)
  const [messages, setMessages] = useState([])
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loginUrl, setLoginUrl] = useState('')
  const [loading, setLoading] = useState(false)
  const [acting, setActing] = useState(false)
  const [sending, setSending] = useState(false)
  const [filesEnabled, setFilesEnabled] = useState(true)
  const [welcome, setWelcome] = useState(false)
  const [uploading, setUploading] = useState(false)
  const uploadInput = useRef(null)
  const selection = useRef(0)
  const busy = useRef(false)
  const accountId = auth?.authenticated ? auth.account?.id : null
  const planEnabled = Boolean(auth?.authenticated && auth.account?.plan_enabled)

  const refreshAuth = useCallback(async () => {
    try {
      const result = await api.get('/auth')
      setAuth(result)
      if (result.error) setError(result.error)
      if (!result.pending) setLoginUrl('')
    } catch (failure) {
      setError(failure.message)
    }
  }, [])

  useEffect(() => {
    refreshAuth()
    const onFocus = () => {
      if (!busy.current) refreshAuth()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refreshAuth])

  useEffect(() => {
    let active = true
    selection.current += 1
    setConversation(null)
    setMessages([])
    setConversations([])
    setModels([])
    setModel('')
    setDraft('')
    setWelcome(false)
    if (!accountId) {
      setLoading(false)
      return () => { active = false }
    }
    const load = async () => {
      setLoading(true)
      setError('')
      const results = await Promise.allSettled([
        api.get('/conversations'),
        planEnabled ? api.get('/models') : Promise.resolve({ models: [] }),
      ])
      if (!active) return
      const [chats, catalog] = results
      if (chats.status === 'fulfilled') setConversations(chats.value.conversations)
      if (catalog.status === 'fulfilled') {
        setModels(catalog.value.models)
        setModel(catalog.value.models[0]?.id || '')
      }
      const failed = results.find(result => result.status === 'rejected')
      if (failed) setError(failed.reason.message)
      setLoading(false)
      if (planEnabled) {
        try {
          setWelcome(!localStorage.getItem(`chatgpt-plan-welcome:${accountId}`))
        } catch {
          setWelcome(true)
        }
      }
    }
    load()
    return () => { active = false }
  }, [accountId, planEnabled])

  const startSignIn = async savedId => {
    if (busy.current) return
    setActing(true)
    setError('')
    setNotice('')
    const popup = window.open('about:blank', '_blank')
    if (popup) popup.opener = null
    try {
      const result = await api.post('/auth/start', savedId ? { account_id: savedId } : {})
      setLoginUrl(result.url)
      if (popup) popup.location.href = result.url
      setNotice('Finish signing in, then return here and refresh the connection.')
    } catch (failure) {
      popup?.close()
      setError(failure.message)
    } finally {
      setActing(false)
    }
  }

  const selectAccount = async id => {
    if (!id || busy.current) return
    setActing(true)
    setError('')
    setNotice('')
    try {
      setAuth(await api.post('/auth/select', { account_id: id }))
    } catch (failure) {
      setError(failure.message)
    } finally {
      setActing(false)
    }
  }

  const signOut = async () => {
    if (busy.current) return
    setActing(true)
    setError('')
    try {
      const result = await api.post('/auth/logout')
      setNotice(result.message || 'Signed out. Your saved chats are kept.')
      await refreshAuth()
    } catch (failure) {
      setError(failure.message)
    } finally {
      setActing(false)
    }
  }

  const openConversation = async id => {
    if (busy.current) return
    const version = ++selection.current
    setLoading(true)
    setError('')
    try {
      const result = await api.get(`/conversations/${encodeURIComponent(id)}`)
      if (version !== selection.current) return
      setConversation(result.conversation)
      setMessages(result.messages)
      setDraft('')
    } catch (failure) {
      if (version === selection.current) setError(failure.message)
    } finally {
      if (version === selection.current) setLoading(false)
    }
  }

  const newConversation = () => {
    if (busy.current) return
    selection.current += 1
    setConversation(null)
    setMessages([])
    setDraft('')
    setError('')
    setLoading(false)
  }

  const upsertMessage = message => {
    setMessages(current => current.some(item => item.id === message.id)
      ? current.map(item => item.id === message.id ? message : item)
      : [...current, message])
  }

  const send = async event => {
    event.preventDefault()
    const content = draft.trim()
    if (!content || busy.current || loading || acting || !planEnabled || !(conversation?.model || model)) return
    busy.current = true
    setSending(true)
    setError('')
    setNotice('')
    let activeConversation = conversation
    try {
      if (!activeConversation) {
        const result = await api.post('/conversations', { model })
        activeConversation = result.conversation
        setConversation(activeConversation)
        setConversations(current => [activeConversation, ...current])
      }
      await api.sendMessage(activeConversation.id, content, (type, data) => {
        if (type === 'message') {
          upsertMessage(data)
          if (data.role === 'user') setDraft('')
        }
        if (type === 'delta') {
          setMessages(current => current.map(item => item.id === data.id ? { ...item, content: item.content + data.delta } : item))
        }
        if (type === 'tool') {
          setMessages(current => current.map(item => {
            if (item.id !== data.id) return item
            const activity = item.tool_activity || []
            return {
              ...item,
              tool_activity: activity.some(tool => tool.call_id === data.activity.call_id)
                ? activity.map(tool => tool.call_id === data.activity.call_id ? data.activity : tool)
                : [...activity, data.activity]
            }
          }))
        }
        if (type === 'done') {
          upsertMessage(data.message)
          setConversation(data.conversation)
        }
      }, filesEnabled)
    } catch (failure) {
      setError(failure.message)
      if (activeConversation) {
        try {
          const saved = await api.get(`/conversations/${encodeURIComponent(activeConversation.id)}`)
          setConversation(saved.conversation)
          setMessages(saved.messages)
        } catch {
          setNotice('The saved transcript could not be loaded. Use Reload chat to try again.')
        }
      }
    } finally {
      try {
        const result = await api.get('/conversations')
        setConversations(result.conversations)
      } catch {
        setNotice('Chat list could not be refreshed. Reopen the page to reconnect.')
      }
      busy.current = false
      setSending(false)
    }
  }

  const upload = async event => {
    const chosen = [...event.target.files]
    event.target.value = ''
    if (!chosen.length) return
    setUploading(true)
    setError('')
    setNotice('')
    try {
      for (const file of chosen) await api.uploadFile(file.name, file)
      setNotice(`Uploaded ${chosen.map(file => file.name).join(', ')} to your files.`)
    } catch (failure) {
      setError(failure.message)
    } finally {
      setUploading(false)
    }
  }

  const dismissWelcome = () => {
    try {
      localStorage.setItem(`chatgpt-plan-welcome:${accountId}`, '1')
    } catch {
      // The notice can still be dismissed when browser storage is unavailable.
    }
    setWelcome(false)
  }

  return (
    <DevScope id="tzqky7w" state={{ accountId, loading, sending, acting }}>
      <main className="chatgpt">
        <DevScope id="5hd37gr" state={{ accountId, chatCount: conversations.length }}>
          <aside className="chatgpt__sidebar column">
            <header className="column chatgpt__brand">
              <p className="chatgpt__eyebrow">Personal workspace</p>
              <h1>Chats</h1>
              <p className="chatgpt__hint">Your conversations, in your database.</p>
            </header>
            <DevScope id="13vxs3u" state={{ accountId, authenticated: Boolean(auth?.authenticated), planEnabled, acting }}>
              <section className="account column card-section" aria-label="ChatGPT account">
                <strong>{auth?.account?.email || auth?.account?.label || 'Connect ChatGPT'}</strong>
                {auth?.accounts?.length > 0 && (
                  <DevScope id="ao528pg" state={{ accountId }}>
                    <label className="column account__field">
                      Saved accounts
                      <select value={auth?.account?.id || ''} onChange={event => selectAccount(event.target.value)} disabled={acting || sending || loading}>
                        <option value="" disabled>Select an account</option>
                        {auth.accounts.map(account => <option key={account.id} value={account.id}>{account.label || account.email || account.id}</option>)}
                      </select>
                    </label>
                  </DevScope>
                )}
                {auth?.authenticated && !planEnabled && <p className="chatgpt__hint">Sign in again and allow ChatGPT plan use to send messages.</p>}
                {(!auth?.authenticated || !planEnabled) && <Button devId="b6e2uhr" type="button" data-oai-siwc-button="" disabled={acting || sending || !auth} onClick={() => startSignIn(auth?.account?.id)}>Continue with ChatGPT</Button>}
                <div className="row account__actions">
                  {auth?.authenticated && <Button devId="tj073yh" type="button" variant="ghost" size="sm" onClick={signOut} disabled={acting || sending}>Sign out</Button>}
                  {auth?.accounts?.length > 0 && <Button devId="8h4ynxs" type="button" variant="ghost" size="sm" onClick={() => startSignIn()} disabled={acting || sending}>Add account</Button>}
                </div>
                <Button devId="i79oyzl" type="button" variant="secondary" size="sm" onClick={refreshAuth} disabled={acting || sending}>Refresh connection</Button>
                {loginUrl && <DevScope id="xsi3blg"><a href={loginUrl} target="_blank" rel="noreferrer">Open sign-in page</a></DevScope>}
              </section>
            </DevScope>
            <div className="row">
              <h2 className="chatgpt__section-title">Saved chats</h2>
              <Button devId="p5afy22" type="button" variant="secondary" size="sm" onClick={newConversation} disabled={!accountId || sending || acting}>New chat</Button>
            </div>
            <DevScope id="6tnjmg9" state={{ chatCount: conversations.length, loading }}>
              <nav className="chat-list column" aria-label="Saved chats">
                {conversations.map(chat => (
                  <DevScope id="rnpvzst" key={chat.id} state={{ chatId: chat.id, active: conversation?.id === chat.id }}>
                    <button type="button" className={`chat-list__item column${conversation?.id === chat.id ? ' chat-list__item--active' : ''}`} aria-current={conversation?.id === chat.id ? 'page' : undefined} onClick={() => openConversation(chat.id)} disabled={sending || acting}>
                      <span className="chat-list__title">{chat.title || 'New chat'}</span>
                      <span className="chat-list__date">{new Date(chat.updated_at || chat.created_at).toLocaleDateString()}</span>
                    </button>
                  </DevScope>
                ))}
                {!conversations.length && <DevScope id="6nf1ylg" state={{ loading }}><p className="chatgpt__hint">{loading ? 'Loading chats…' : 'Your saved chats will appear here.'}</p></DevScope>}
              </nav>
            </DevScope>
          </aside>
        </DevScope>
        <DevScope id="dozi20a" state={{ conversationId: conversation?.id || null, sending, loading }}>
          <section className="chatgpt__conversation column" aria-label="Conversation">
            <header className="chatgpt__header row">
              <div className="column chatgpt__heading">
                <h2>{conversation?.title || 'New conversation'}</h2>
                <p className="chatgpt__hint">New chats are saved here. Existing ChatGPT history is not imported.</p>
              </div>
              {conversation && <DevScope id="s486mp5" state={{ conversationId: conversation.id }}><a className="chatgpt__export" href={api.exportUrl(conversation.id)} download>Export JSON</a></DevScope>}
            </header>
            <DevScope id="p5q26vw" state={{ model: conversation?.model || model, filesEnabled }}>
              <div className="row chatgpt__toolbar">
                <DevScope id="u8owjom" state={{ model: conversation?.model || model }}>
                  <label className="row chatgpt__model">
                    Model
                    <select value={conversation?.model || model} onChange={event => setModel(event.target.value)} disabled={Boolean(conversation) || sending || loading || !models.length}>
                      {!models.length && !conversation && <option value="">{accountId ? 'No models available' : 'Sign in to choose'}</option>}
                      {conversation && !models.some(item => item.id === conversation.model) && <option value={conversation.model}>{conversation.model}</option>}
                      {models.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
                    </select>
                  </label>
                </DevScope>
                <DevScope id="vppb8mz" state={{ filesEnabled }}>
                  <label className="row chatgpt__files" title="Allow reading saved notes and saving files when you ask">
                    <input type="checkbox" checked={filesEnabled} onChange={event => setFilesEnabled(event.target.checked)} disabled={sending} />
                    Files
                  </label>
                </DevScope>
                <DevScope id="k4w9zrf" state={{ uploading }}>
                  <div className="row chatgpt__upload">
                    <input ref={uploadInput} type="file" className="chatgpt__upload-input" multiple onChange={upload} />
                    <Button devId="m7c2xha" type="button" variant="ghost" size="sm" disabled={!accountId || uploading} loading={uploading} onClick={() => uploadInput.current?.click()}>Upload file</Button>
                  </div>
                </DevScope>
                {conversation && <Button devId="qglxpk0" type="button" variant="ghost" size="sm" disabled={sending || loading} onClick={() => openConversation(conversation.id)}>Reload chat</Button>}
              </div>
            </DevScope>
            {error && <DevScope id="bjla4cf"><div className="chatgpt__alert chatgpt__alert--error" role="alert">{error}</div></DevScope>}
            {notice && <DevScope id="siuiq9w"><div className="chatgpt__alert" role="status">{notice}</div></DevScope>}
            {welcome && (
              <DevScope id="hc71fnf">
                <section className="chatgpt__welcome column card-section" role="dialog" aria-labelledby="plan-welcome-title">
                  <h3 id="plan-welcome-title">You’re using your ChatGPT plan</h3>
                  <p>Eligible requests use your plan or available credits. <DevScope id="qw8rlsp"><a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage usage in ChatGPT settings.</a></DevScope></p>
                  <Button devId="otlhn3j" type="button" size="sm" onClick={dismissWelcome}>Got it</Button>
                </section>
              </DevScope>
            )}
            <Transcript devId="kt89bkl" key={conversation?.id || 'new'} messages={messages} busy={sending} />
            <Composer devId="2twlua9" draft={draft} onDraft={setDraft} onSend={send} disabled={!planEnabled || loading || acting || !(conversation?.model || model)} sending={sending} planEnabled={planEnabled} />
          </section>
        </DevScope>
      </main>
    </DevScope>
  )
}

export default ChatWorkspace
