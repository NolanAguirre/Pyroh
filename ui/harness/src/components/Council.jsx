import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import api from '../api'
import useProviders, { loadProviders } from '../useProviders'
import { defaultSessionModel } from '../newSessionDefaults'
import CouncilMemberSettings from './CouncilMemberSettings'
import CouncilHistory from './CouncilHistory'
import CouncilResult from './CouncilResult'
import useRunDetails from './useRunDetails'
import './Council.css'

const MAX_MEMBERS = 10
const memberProviders = providers => {
  const implemented = providers.filter(provider => provider.implemented)
  const withModels = implemented.filter(provider => defaultSessionModel(provider)?.id)
  return withModels.length ? withModels : implemented
}
const makeMember = (provider, id) => ({
  id, provider: provider?.id || 'codex', model: defaultSessionModel(provider)?.id || '',
  ...(provider?.id === 'codex' ? { codex: { sandbox: 'read-only', approvalPolicy: 'never', webSearch: 'cached' } } : {}),
})
const memberIssue = (members, providers) => {
  if (members.length < 2 || members.length > MAX_MEMBERS) {
    return { message: `Choose 2 to ${MAX_MEMBERS} members.`, target: 'council-members' }
  }
  for (const member of members) {
    const name = member.name?.trim() || member.id
    if (!providers.some(provider => provider.id === member.provider && provider.implemented)) {
      return { message: `Choose an available provider for ${name}.`, target: `council-provider-${member.id}` }
    }
    if (!member.model?.trim()) {
      return { message: `Choose a model for ${name}.`, target: `council-model-${member.id}` }
    }
  }
  return null
}
const statusLabel = (status) => status.replaceAll('_', ' ')

const Council = ({ devId, workspace, onOpenSession }) => {
  const providers = useProviders(workspace.id)
  const [draft, setDraft] = useState(null)
  const configuration = draft && {
    ...draft,
    members: draft.members.map(member => {
      if (member.model?.trim()) return member
      const provider = providers.find(item => item.id === member.provider)
      const model = defaultSessionModel(provider)
      return model?.id ? { ...member, model: model.id } : member
    }),
  }
  const [prompt, setPrompt] = useState('')
  const [runs, setRuns] = useState([])
  const [historyError, setHistoryError] = useState('')
  const [historyRevision, setHistoryRevision] = useState(0)
  const [selectedId, setSelectedId] = useState('')
  const [acting, setActing] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const busy = acting || retrying
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loadRevision, setLoadRevision] = useState(0)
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
    ]).then(([settings, available]) => {
      if (controller.signal.aborted) return
      const defaults = memberProviders(available)
      setDraft({ ...settings.config, members: settings.config.members.length ? settings.config.members : [
        makeMember(defaults[0], 'member_1'), makeMember(defaults[1] || defaults[0], 'member_2'),
      ] })
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message)
    })
    return () => controller.abort()
  }, [workspace.id, loadRevision])

  useEffect(() => {
    const controller = new AbortController()
    setHistoryError('')
    api.listCouncilRuns(workspace.id, { signal: controller.signal }).then(history => {
      if (controller.signal.aborted) return
      setRuns(history.runs)
      if (!historyRevision) {
        const initial = history.runs.find(item => item.status === 'running') || history.runs[0]
        setSelectedId(previous => previous || initial?.id || '')
      }
    }).catch(cause => {
      if (!controller.signal.aborted) setHistoryError(cause.message)
    })
    return () => controller.abort()
  }, [workspace.id, historyRevision])

  const updateHistory = useCallback(current => {
    setRuns(previous => [{ ...current, prompt: current.prompt.slice(0, 200) }, ...previous.filter(item => item.id !== current.id)])
  }, [])
  const { run, error: pollError, refreshRun } = useRunDetails(api.getCouncilRun, selectedId, { onLoad: updateHistory })

  const act = async (action) => {
    if (actionLock.current) return
    actionLock.current = true
    setActing(true)
    setError('')
    setNotice('')
    try { await action() }
    catch (cause) { if (mounted.current) setError(cause.message) }
    finally {
      actionLock.current = false
      if (mounted.current) setActing(false)
    }
  }
  const startRun = () => act(async () => {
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
    setHistoryRevision(value => value + 1)
    refreshRun()
  })
  const save = () => act(async () => {
    const result = await api.saveCouncilConfig(workspace.id, configuration)
    if (!mounted.current) return
    setDraft(result.config)
    setNotice('Council defaults saved for this server.')
  })
  const refresh = () => {
    setHistoryRevision(value => value + 1)
    refreshRun()
  }
  const stop = () => act(async () => {
    await api.stopCouncilRun(selectedId)
    if (mounted.current) {
      setNotice('Stop requested. Waiting for the council to finish stopping.')
      refreshRun()
    }
  })
  const updateMember = (id, member) => setDraft(previous => ({ ...previous,
    members: previous.members.map(item => item.id === id ? member : item),
  }))
  const addMember = () => {
    const id = `member_${crypto.randomUUID().slice(0, 8)}`
    setDraft(previous => previous.members.length >= MAX_MEMBERS ? previous : {
      ...previous, members: [...previous.members, makeMember(memberProviders(providers)[0], id)],
    })
  }
  const frozen = busy || Boolean(pending)
  const membersError = configuration && memberIssue(configuration.members, providers)
  const startIssue = !pending && (!prompt.trim()
    ? { message: 'Enter a council prompt to start.', target: 'council-prompt' }
    : membersError)
  const start = () => {
    if (startIssue) {
      document.getElementById(startIssue.target)?.focus()
      return
    }
    return startRun()
  }

  return (
    <DevScope id={devId} state={{ selected: selectedId || undefined, busy: busy || undefined }}>
      <div className="council__content column">
        {!configuration && error && <DevScope id="28tta00"><p className="hint hint--error" role="alert">{error}</p></DevScope>}
        {!configuration ? (
          <Button onClick={() => setLoadRevision(value => value + 1)} devId="ojf3xnb">Reload council settings</Button>
        ) : (
          <>
            <p className="hint">Members answer independently in Ask mode, review proposals, ask questions and vote to approve, defer or deny each proposal. They then vote on the exact combined message. Provider permissions and project instructions still apply.</p>
            <DevScope id="hngwoxx">
              <label className="field">
                <span className="field__label">Council prompt</span>
                <textarea id="council-prompt" className="council__input council__prompt" required disabled={frozen} value={prompt} maxLength={50000}
                  placeholder="What should the council decide?" onChange={event => setPrompt(event.target.value)} />
              </label>
            </DevScope>
            {error && <DevScope id="w2dn7ft"><p className="hint hint--error" role="alert">{error}</p></DevScope>}
            {pending && <DevScope id="mkve8l2"><p className="hint">Request {pending.id} is pending. Retry uses the same request and cannot create a duplicate run.</p></DevScope>}
            {startIssue && <p className="hint" id="council-start-hint" role="status">{startIssue.message}</p>}
            <div className="council__row row">
            <Button variant="primary" loading={acting} disabled={busy}
                aria-describedby={startIssue ? 'council-start-hint' : undefined} onClick={start} devId="qch6kdi">
                {pending ? 'Retry start' : 'Start council'}
              </Button>
            </div>
            <DevScope id="tsijo58" state={{ members: configuration.members.length }}>
              <fieldset id="council-members" tabIndex={-1} className="council__settings column" disabled={frozen} inert={frozen}>
                <legend>Members and limits</legend>
                <div className="council__members">
                  {configuration.members.map(member => (
                    <CouncilMemberSettings key={member.id} devId="pfy01no" member={member} providers={providers}
                      onChange={next => updateMember(member.id, next)} removable={configuration.members.length > 2}
                      onRemove={() => setDraft(previous => ({ ...previous, members: previous.members.filter(item => item.id !== member.id) }))} />
                  ))}
                </div>
                <div className="council__vote-heading row">
                  <Button disabled={configuration.members.length >= MAX_MEMBERS} onClick={addMember} devId="uk6vk2j">Add member</Button>
                  <span className="hint">{configuration.members.length} of {MAX_MEMBERS} members</span>
                </div>
                <div className="council__row row">
                  <DevScope id="gs9fztq">
                    <label className="field">
                      <span className="field__label">Maximum rounds</span>
                      <input className="council__input" type="number" min={1} max={10} value={configuration.maxRounds}
                        onChange={event => setDraft(previous => ({ ...previous, maxRounds: Number(event.target.value) }))} />
                    </label>
                  </DevScope>
                  <DevScope id="wuurqbg">
                    <label className="field">
                      <span className="field__label">Total time limit (seconds)</span>
                      <input className="council__input" type="number" min={1} max={7200} value={configuration.timeoutMs / 1000}
                        onChange={event => setDraft(previous => ({ ...previous, timeoutMs: Number(event.target.value) * 1000 }))} />
                    </label>
                  </DevScope>
                  <DevScope id="k1er4rm">
                    <label className="field">
                      <span className="field__label">Each turn (seconds)</span>
                      <input className="council__input" type="number" min={1} max={1800} value={configuration.turnTimeoutMs / 1000}
                        onChange={event => setDraft(previous => ({ ...previous, turnTimeoutMs: Number(event.target.value) * 1000 }))} />
                    </label>
                  </DevScope>
                </div>
                <Button disabled={Boolean(membersError) || frozen} onClick={save} devId="0joxrzp">Save defaults</Button>
              </fieldset>
            </DevScope>
            {notice && <DevScope id="cvn99bq"><p className="hint" role="status">{notice}</p></DevScope>}
          </>
        )}
        <CouncilHistory workspaceId={workspace.id} devId="16bynng" />
        {historyError && <p className="hint hint--error" role="alert">Could not load saved runs. {historyError}</p>}
        <div className="council__row row">
          <Button disabled={busy} onClick={refresh} devId="cvxv88g">Refresh saved runs</Button>
        </div>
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
        {run && run.workspaceId !== workspace.id && <DevScope id="f5143wm"><p className="hint hint--error" role="alert">This council belongs to another workspace.</p></DevScope>}
        {run && run.workspaceId === workspace.id && (
          <CouncilResult workspaceId={workspace.id} run={run} onOpenSession={onOpenSession} busy={busy} onStop={stop}
            onRefresh={refreshRun} onBusyChange={setRetrying} />
        )}
      </div>
    </DevScope>
  )
}

export default Council
