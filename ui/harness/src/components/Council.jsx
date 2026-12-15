import { useEffect, useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import api from '../api'
import useProviders, { loadProviders } from '../useProviders'
import CouncilMemberSettings from './CouncilMemberSettings'
import './Council.css'

const makeMember = (provider, id) => ({
  id, provider: provider?.id || 'codex', model: provider?.models?.[0]?.id || '',
  ...(provider?.id === 'codex' ? { codex: { sandbox: 'read-only', approvalPolicy: 'never', webSearch: 'cached' } } : {}),
})
const statusLabel = (status) => status.replaceAll('_', ' ')

const Council = ({ devId, workspace, onOpenSession }) => {
  const providers = useProviders(workspace.id)
  const [configuration, setConfiguration] = useState(null)
  const [prompt, setPrompt] = useState('')
  const [runs, setRuns] = useState([])
  const [selectedId, setSelectedId] = useState('')
  const [run, setRun] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [notice, setNotice] = useState('')
  const [loadRevision, setLoadRevision] = useState(0)
  const [pollRevision, setPollRevision] = useState(0)
  const [pending, setPending] = useState(null)
  const actionLock = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    Promise.all([
      api.getCouncilConfig(workspace.id, { signal: controller.signal }),
      loadProviders(workspace.id),
      api.listCouncilRuns(workspace.id, { signal: controller.signal }),
    ]).then(([settings, available, history]) => {
      if (controller.signal.aborted) return
      const implemented = available.filter(provider => provider.implemented)
      setConfiguration({ ...settings.config, members: settings.config.members.length ? settings.config.members : [
        makeMember(implemented[0], 'member_1'), makeMember(implemented[1] || implemented[0], 'member_2'),
      ] })
      setRuns(history.runs)
      setSelectedId(history.runs.find(item => item.status === 'running')?.id || history.runs[0]?.id || '')
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message)
    })
    return () => controller.abort()
  }, [workspace.id, loadRevision])

  useEffect(() => {
    setRun(null)
    setPollError('')
    if (!selectedId) return
    const controller = new AbortController()
    let timer
    const load = async () => {
      try {
        const { run: current } = await api.getCouncilRun(selectedId, { signal: controller.signal })
        if (controller.signal.aborted) return
        setRun(current)
        setPollError('')
        setRuns(previous => [{ ...current, prompt: current.prompt.slice(0, 200) }, ...previous.filter(item => item.id !== current.id)])
        if (current.status === 'running') timer = setTimeout(load, 1500)
      } catch (cause) {
        if (controller.signal.aborted) return
        setPollError(cause.message)
        timer = setTimeout(load, 5000)
      }
    }
    load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [selectedId, pollRevision])

  const act = async (action) => {
    if (actionLock.current) return
    actionLock.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try { await action() }
    catch (cause) { if (mounted.current) setError(cause.message) }
    finally {
      actionLock.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const start = () => act(async () => {
    const request = pending || { ...configuration, id: crypto.randomUUID(), workspaceId: workspace.id, prompt }
    setPending(request)
    let created
    try { ({ run: created } = await api.startCouncil(request)) }
    catch (cause) {
      if ([400, 404, 409, 413, 415, 422].includes(cause.status) && mounted.current) setPending(null)
      throw cause
    }
    if (!mounted.current) return
    setPending(null)
    setRuns(previous => [created, ...previous.filter(item => item.id !== created.id)])
    setSelectedId(created.id)
    setPollRevision(value => value + 1)
  })
  const save = () => act(async () => {
    const result = await api.saveCouncilConfig(workspace.id, configuration)
    if (!mounted.current) return
    setConfiguration(result.config)
    setNotice('Council defaults saved for this server.')
  })
  const refresh = () => act(async () => {
    const history = await api.listCouncilRuns(workspace.id)
    if (!mounted.current) return
    setRuns(history.runs)
    setPollRevision(value => value + 1)
  })
  const stop = () => act(async () => {
    await api.stopCouncilRun(selectedId)
    if (mounted.current) {
      setNotice('Stop requested. Waiting for the council to finish stopping.')
      setPollRevision(value => value + 1)
    }
  })
  const updateMember = (id, member) => setConfiguration(previous => ({ ...previous,
    members: previous.members.map(item => item.id === id ? member : item),
  }))
  const addMember = () => {
    const id = `member_${crypto.randomUUID().slice(0, 8)}`
    setConfiguration(previous => ({ ...previous, members: [...previous.members, makeMember(providers.find(provider => provider.implemented), id)] }))
  }
  const running = runs.some(item => item.status === 'running')
  const frozen = busy || Boolean(pending)
  const valid = configuration?.members.length >= 2 && configuration.members.every(member => member.model.trim() && providers.some(provider => provider.id === member.provider && provider.implemented))
  const runMemberName = id => {
    const configured = run?.configuration?.members?.find(member => member.id === id)
    const member = run?.members.find(item => item.id === id)
    return configured?.name?.trim() || member?.name?.trim() || id
  }

  return (
    <DevScope id={devId} state={{ selected: selectedId || undefined, busy: busy || undefined }}>
      <div className="council__content column">
        {error && <DevScope id="28tta00"><p className="hint hint--error" role="alert">{error}</p></DevScope>}
        {notice && <DevScope id="cvn99bq"><p className="hint" role="status">{notice}</p></DevScope>}
        {!configuration ? (
          <DevScope id="ojf3xnb"><Button onClick={() => setLoadRevision(value => value + 1)}>Reload council settings</Button></DevScope>
        ) : (
          <>
            <p className="hint">Members answer independently in Ask mode, then vote on one exact message. No approval carries into the next round. Provider permissions and project instructions still apply.</p>
            <DevScope id="tsijo58" state={{ members: configuration.members.length }}>
              <fieldset className="council__settings column" disabled={frozen} inert={frozen}>
                <legend>Members and limits</legend>
                <div className="council__members">
                  {configuration.members.map(member => (
                    <CouncilMemberSettings key={member.id} devId="pfy01no" member={member} providers={providers}
                      onChange={next => updateMember(member.id, next)} removable={configuration.members.length > 2}
                      onRemove={() => setConfiguration(previous => ({ ...previous, members: previous.members.filter(item => item.id !== member.id) }))} />
                  ))}
                </div>
                <Button disabled={configuration.members.length >= 8} onClick={addMember}>Add member</Button>
                <div className="council__row row">
                  <DevScope id="gs9fztq">
                    <label className="field">
                      <span className="field__label">Maximum rounds</span>
                      <input className="council__input" type="number" min={1} max={10} value={configuration.maxRounds}
                        onChange={event => setConfiguration(previous => ({ ...previous, maxRounds: Number(event.target.value) }))} />
                    </label>
                  </DevScope>
                  <DevScope id="wuurqbg">
                    <label className="field">
                      <span className="field__label">Total time limit (seconds)</span>
                      <input className="council__input" type="number" min={1} max={7200} value={configuration.timeoutMs / 1000}
                        onChange={event => setConfiguration(previous => ({ ...previous, timeoutMs: Number(event.target.value) * 1000 }))} />
                    </label>
                  </DevScope>
                  <DevScope id="k1er4rm">
                    <label className="field">
                      <span className="field__label">Each turn (seconds)</span>
                      <input className="council__input" type="number" min={1} max={1800} value={configuration.turnTimeoutMs / 1000}
                        onChange={event => setConfiguration(previous => ({ ...previous, turnTimeoutMs: Number(event.target.value) * 1000 }))} />
                    </label>
                  </DevScope>
                </div>
                <Button disabled={!valid || frozen} onClick={save}>Save defaults</Button>
                <DevScope id="hngwoxx">
                  <label className="field">
                    <span className="field__label">Council prompt</span>
                    <textarea className="council__input council__prompt" value={prompt} maxLength={50000} onChange={event => setPrompt(event.target.value)} />
                  </label>
                </DevScope>
              </fieldset>
            </DevScope>
            {pending && <p className="hint">Request {pending.id} is pending. Retry uses the same request and cannot create a duplicate run.</p>}
            <div className="council__row row">
              <Button variant="primary" loading={busy} disabled={busy || (!pending && (!valid || !prompt.trim() || running))} onClick={start}>
                {pending ? 'Retry start' : 'Start council'}
              </Button>
              <Button disabled={busy} onClick={refresh}>Refresh saved runs</Button>
            </div>
          </>
        )}
        <DevScope id="6ywn9g9" state={{ selected: selectedId || undefined }}>
          <label className="field">
            <span className="field__label">Saved runs for {workspace.name}</span>
            <select className="council__input" value={selectedId} disabled={busy} onChange={event => setSelectedId(event.target.value)}>
              <option value="">Select a run</option>
              {runs.map(item => <option key={item.id} value={item.id}>{new Date(item.createdAt).toLocaleString()} · {statusLabel(item.status)} · {item.prompt.slice(0, 70)}</option>)}
            </select>
          </label>
        </DevScope>
        {pollError && <DevScope id="c6gjgpv"><p className="hint hint--error" role="alert">Status unavailable: {pollError}. Retrying.</p></DevScope>}
        {run && (
          <DevScope id="ut43nr3" state={{ run: run.id, status: run.status }}>
            <section className="council__result card-section column">
              <div className="council__row row">
                <h2>{statusLabel(run.status)}</h2>
                {run.status === 'running' && <Button disabled={busy} onClick={stop}>Stop council</Button>}
              </div>
              <p className="hint">Run {run.id} · {run.phase} · {run.rounds.length} / {run.configuration.maxRounds} rounds</p>
              {run.reason && <p role="status">{run.reason}</p>}
              <details><summary>Original prompt</summary><pre className="council__text">{run.prompt}</pre></details>
              {run.message !== null && <><h3>Agreed message</h3><pre className="council__text">{run.message}</pre></>}
              <h3>Independent answers</h3>
              {run.members.map(member => (
                <details key={member.id}>
                  <summary className="council__member-name" title={member.id}>{runMemberName(member.id)} · {member.provider} / {member.model}{member.error ? ' · failed' : ''}</summary>
                  {member.sessionId && <Button variant="ghost" size="sm" onClick={() => onOpenSession(run.workspaceId, member.sessionId)}>Open session {member.sessionId}</Button>}
                  {member.error && <p className="hint hint--error">{member.error}</p>}
                  {member.stopError && <p className="hint hint--error">Could not stop member: {member.stopError}</p>}
                  <pre className="council__text">{member.answer || 'No answer yet'}</pre>
                </details>
              ))}
              <h3>Proposals and ballots</h3>
              {run.rounds.map(round => (
                <details key={round.proposal.id}>
                  <summary>Round {round.number} · {round.ballots.filter(ballot => ballot.valid && ballot.approve).length} / {run.members.length} approvals</summary>
                  <p className="hint council__hash">Proposal {round.proposal.id} · SHA-256 {round.proposal.sha256}</p>
                  <pre className="council__text">{round.proposal.text}</pre>
                  {round.ballots.map(ballot => (
                    <div key={ballot.memberId} className="council__ballot">
                      <strong className="council__member-name" title={ballot.memberId}>{runMemberName(ballot.memberId)}: {!ballot.valid ? 'invalid ballot' : ballot.humanRequired ? 'human required' : ballot.approve ? 'approved' : 'rejected'}</strong>
                      <p className="council__text">{ballot.reason}</p>
                      <details><summary>Raw ballot</summary><pre className="council__text">{ballot.raw}</pre></details>
                    </div>
                  ))}
                </details>
              ))}
            </section>
          </DevScope>
        )}
      </div>
    </DevScope>
  )
}

export default Council
