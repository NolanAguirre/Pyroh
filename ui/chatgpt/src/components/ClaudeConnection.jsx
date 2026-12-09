import { useEffect, useRef, useState } from 'react'
import { Button, Card, CardHeader, CardSection } from 'component-library'
import createChatApi from '../common/chatApi.js'
import './ClaudeConnection.css'

const api = createChatApi()

const ClaudeConnection = ({ accountId, connection, canManage, onRefresh }) => {
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const requests = useRef(null)

  useEffect(() => {
    const scope = { accountId, controller: new AbortController(), busy: false }
    requests.current = scope
    setBusy('')
    setError('')
    return () => scope.controller.abort()
  }, [accountId, canManage])

  const run = async action => {
    const scope = requests.current
    if (!accountId || !scope || scope.accountId !== accountId || scope.busy || scope.controller.signal.aborted) return
    if (action === 'disconnect' && !canManage) return
    const signal = scope.controller.signal
    scope.busy = true
    setBusy(action)
    setError('')
    try {
      if (action === 'disconnect') {
        await api.post('/auth/claude/disconnect', { account_id: accountId }, { signal })
        if (signal.aborted) return
      }
      await onRefresh()
    } catch (failure) {
      if (!signal.aborted) setError(failure?.message || 'Could not update the Claude connection. Try again.')
    } finally {
      scope.busy = false
      if (!signal.aborted) setBusy('')
    }
  }

  const status = !connection
    ? 'Connection status unavailable.'
    : connection.connected
      ? 'Connected.'
      : connection.installed
        ? 'Not connected.'
        : 'Claude Code CLI is not installed on the machine running the chat service.'
  const disabled = !accountId || Boolean(busy)

  return (
    <Card>
      <CardHeader>Claude Code connection</CardHeader>
      <CardSection>
        <div className="chatgpt-settings__form column" aria-busy={Boolean(busy)}>
          <p className="chatgpt-settings__hint" role="status">{status}</p>
          {canManage ? (
            <>
              <p className="chatgpt-settings__hint">Connect using the official, unmodified Claude Code CLI on the machine running the chat service.</p>
              <p className="chatgpt-settings__hint">This connection is shared across devices. Disconnecting it affects all devices using this account.</p>
              {accountId && connection?.login_command ? (
                <div className="chatgpt-settings__field column">
                  <p className="chatgpt-settings__hint">Run this account-specific command on that machine. Complete the CLI login, then refresh the connection.</p>
                  <pre className="claude-connection__command" aria-label="Claude Code login command"><code>{connection.login_command}</code></pre>
                </div>
              ) : !connection?.connected && (
                <p className="chatgpt-settings__hint">The login command is unavailable. Refresh the connection to check again.</p>
              )}
            </>
          ) : (
            <p className="chatgpt-settings__hint">Choose a server account to manage its Claude connection.</p>
          )}
          <div className="chatgpt-settings__actions row">
            <Button type="button" variant="secondary" size="sm" disabled={disabled} loading={busy === 'refresh'} onClick={() => run('refresh')}>Refresh connection</Button>
            {canManage && (
              <Button type="button" variant="danger" size="sm" disabled={disabled || !connection?.connected} loading={busy === 'disconnect'} onClick={() => run('disconnect')}>Disconnect</Button>
            )}
          </div>
          {busy && <p className="chatgpt-settings__hint" role="status">{busy === 'disconnect' ? 'Disconnecting Claude and refreshing connection…' : 'Refreshing connection…'}</p>}
          {connection?.error && <p className="chatgpt-settings__error" role="alert">{connection.error}</p>}
          {error && <p className="chatgpt-settings__error" role="alert">{error}</p>}
        </div>
      </CardSection>
    </Card>
  )
}

export default ClaudeConnection
