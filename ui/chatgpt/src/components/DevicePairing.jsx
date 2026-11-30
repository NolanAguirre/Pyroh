import { useEffect, useRef, useState } from 'react'
import { Button } from 'component-library'
import createChatApi from '../common/chatApi.js'
import './DevicePairing.css'

const api = createChatApi()

const DevicePairing = ({ auth, disabled, onRedeem, onDisconnect }) => {
  const [code, setCode] = useState('')
  const [pairing, setPairing] = useState(null)
  const [remaining, setRemaining] = useState(0)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const requests = useRef(null)
  const operation = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    requests.current = controller
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!pairing) return
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((Date.parse(pairing.expires_at) - Date.now()) / 1000))
      setRemaining(seconds)
      if (!seconds) {
        setPairing(null)
        setNotice('Pairing code expired. Create a new code to try again.')
      }
    }
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [pairing])

  const run = async (name, action) => {
    if (disabled || operation.current) return
    operation.current = true
    setBusy(name)
    setError('')
    setNotice('')
    const signal = requests.current.signal
    try {
      await action(signal)
    } catch (failure) {
      if (!signal.aborted) setError(failure.message)
    } finally {
      operation.current = false
      if (!signal.aborted) setBusy('')
    }
  }

  const create = () => run('create', async signal => {
    setPairing(null)
    const result = await api.post('/auth/pairing', { account_id: auth.account.id }, { signal })
    if (signal.aborted) return
    setRemaining(Math.max(0, Math.ceil((Date.parse(result.expires_at) - Date.now()) / 1000)))
    setPairing(result)
  })

  const copy = () => run('copy', async signal => {
    if (!navigator.clipboard?.writeText) throw new Error('Copy is unavailable here. Select the code and copy it manually.')
    await navigator.clipboard.writeText(pairing.code)
    if (!signal.aborted) setNotice('Code copied. Enter it on the other device.')
  })

  const redeem = event => {
    event.preventDefault()
    run('redeem', async signal => {
      const changed = await onRedeem(code)
      if (signal.aborted || !changed) return
      setCode('')
      setPairing(null)
      setNotice('Device linked. Your saved chats are available.')
    })
  }

  const disconnect = () => run('disconnect', async signal => {
    const changed = await onDisconnect(auth.account.id)
    if (!signal.aborted && changed) setNotice('This device is disconnected. The original browser is still connected.')
  })

  const blocked = disabled || Boolean(busy)

  return (
    <section className="device-pairing column card-section" aria-label="Link devices">
      <h3 className="device-pairing__title">Link devices</h3>
      <p className="chatgpt__hint">On your connected desktop, create a code. Open this Harness site on your phone, then enter it here to use the same account and saved chats.</p>
      {auth?.authenticated && <>
        <p className="chatgpt__hint">Only give this code to your own device. It grants access to this account. Each new code replaces your previous code.</p>
        <Button type="button" variant="secondary" size="sm" disabled={blocked} onClick={create}>{busy === 'create' ? 'Creating code…' : 'Create pairing code'}</Button>
      </>}
      {pairing && remaining > 0 && (
        <div className="device-pairing__generated column">
          <label className="account__field column">
            <span>Single-use pairing code</span>
            <input className="device-pairing__code" value={pairing.code} readOnly autoComplete="off" spellCheck={false} onFocus={event => event.target.select()} />
          </label>
          <p className="chatgpt__hint">Expires at {new Date(pairing.expires_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} ({Math.ceil(remaining / 60)} min left). Once used, it cannot be used again.</p>
          <Button type="button" variant="ghost" size="sm" disabled={blocked} onClick={copy}>{busy === 'copy' ? 'Copying…' : 'Copy code'}</Button>
        </div>
      )}
      <form className="device-pairing__form column" onSubmit={redeem}>
        <label className="account__field column">
          <span>Code from your connected device</span>
          <input className="device-pairing__code" value={code} onChange={event => setCode(event.target.value)} maxLength={100} autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} disabled={blocked} required />
        </label>
        <Button type="submit" variant="primary" size="sm" disabled={blocked || !code.trim()}>{busy === 'redeem' ? 'Linking device…' : 'Link this device'}</Button>
      </form>
      {auth?.account?.linked && <>
        <p className="chatgpt__hint">Disconnect removes this browser’s access and stops its queued responses. Other devices stay connected.</p>
        <Button type="button" variant="ghost" size="sm" disabled={blocked} onClick={disconnect}>{busy === 'disconnect' ? 'Disconnecting…' : 'Disconnect this device'}</Button>
      </>}
      {busy && <p className="chatgpt__hint" role="status">{busy === 'redeem' ? 'Linking this device…' : busy === 'disconnect' ? 'Disconnecting this device…' : busy === 'copy' ? 'Copying code…' : 'Creating a pairing code…'}</p>}
      {notice && <p className="chatgpt__hint" role="status">{notice}</p>}
      {error && <p className="device-pairing__error" role="alert">{error}</p>}
    </section>
  )
}

export default DevicePairing
