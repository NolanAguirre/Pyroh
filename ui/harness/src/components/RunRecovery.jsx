import { useEffect, useId, useRef, useState } from 'react'
import { Button, DevScope } from 'component-library'
import api from '../api'
import ModelPicker from '../common/ModelPicker'
import ProviderPicker from '../common/ProviderPicker'
import { councilStage } from '../common/councilFormat'
import { asText, targetLabel } from '../common/visionModeFormat'
import { defaultSessionModel } from '../newSessionDefaults'
import useProviders from '../useProviders'
import './RunRecovery.css'

const FailedSeat = ({ seat, draft, providers, onChange }) => {
  const modelId = useId()
  const name = seat.name?.trim() || seat.memberId
  const provider = providers.find(item => item.id === draft?.provider)
  const changeProvider = id => {
    const next = providers.find(item => item.id === id)
    onChange({ provider: id, model: id === seat.provider ? seat.model : defaultSessionModel(next)?.id || '' })
  }
  const changeModel = model => onChange({ ...draft, model })

  return (
    <DevScope id="h84f3ut" state={{ member: seat.memberId, phase: seat.phase }}>
      <div className="run-recovery__seat column">
        <div className="run-recovery__heading row">
          <strong>{name}</strong>
          <span className="hint">{councilStage(seat.phase)} · {targetLabel(seat)}</span>
          <Button size="sm" variant="ghost" aria-expanded={Boolean(draft)} aria-label={`${draft ? 'Keep original' : 'Change provider or model'} for ${name}`}
            onClick={() => onChange(draft ? null : { provider: seat.provider, model: seat.model })}>
            {draft ? 'Keep original' : 'Change provider or model'}
          </Button>
        </div>
        <p className="run-recovery__error">{asText(seat.error)}</p>
        {draft && (
          <div className="run-recovery__fields row">
            <ProviderPicker label={`Provider for ${name}`} providers={providers} value={draft.provider} onChange={changeProvider} />
            <div className="run-recovery__model field">
              <label className="field__label" htmlFor={modelId}>Model for {name}</label>
              {provider?.models?.length ? (
                <ModelPicker id={modelId} provider={provider} value={draft.model} onChange={changeModel} />
              ) : (
                <input id={modelId} className="council__input" value={draft.model} maxLength={200} disabled={!provider?.implemented}
                  onChange={event => changeModel(event.target.value)} placeholder="Enter a model ID" />
              )}
            </div>
            {!providers.length && <p className="hint" role="status">Loading providers…</p>}
            {provider?.error && <p className="hint hint--warn">{provider.error}</p>}
          </div>
        )}
      </div>
    </DevScope>
  )
}

const RunRecovery = ({ run, vision = false, busy, onBusyChange, onRefresh }) => {
  const { token, seats } = run.recovery
  const providers = useProviders(run.workspaceId)
  const [drafts, setDrafts] = useState(new Map())
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const changeSeat = (memberId, draft) => {
    setError('')
    setDrafts(previous => new Map(previous).set(memberId, draft))
  }
  const replacements = seats.flatMap(seat => {
    const draft = drafts.get(seat.memberId)
    if (!draft) return []
    const model = draft.model.trim()
    if (draft.provider === seat.provider && model === seat.model) return []
    return [{ memberId: seat.memberId, provider: draft.provider, model }]
  })
  const invalid = replacements.some(item => !item.model || !providers.some(provider => provider.id === item.provider && provider.implemented))
  const disabled = busy || pending
  const retry = async () => {
    if (disabled || invalid) return
    setPending(true)
    onBusyChange?.(true)
    setError('')
    try {
      const request = vision ? api.retryVisionModeRun : api.retryCouncilRun
      const { run: resumed } = await request(run.id, { token, replacements })
      if (resumed?.id !== run.id || resumed.workspaceId !== run.workspaceId) throw new Error('Unexpected run returned.')
      if (mounted.current) onRefresh(resumed)
    } catch (cause) {
      if (!mounted.current) return
      setError(cause.message)
      // A stale token or a lost response can mean this run has already resumed.
      onRefresh()
    } finally {
      onBusyChange?.(false)
      if (mounted.current) setPending(false)
    }
  }

  return (
    <DevScope id="v2b7c5k" state={{ failed: seats.length, replacements: replacements.length }}>
      <section className="run-recovery card-section column" aria-label="Failed seats" aria-busy={pending}>
        <h3>{seats.length === 1 ? '1 failed seat' : `${seats.length} failed seats`}</h3>
        <fieldset className="run-recovery__seats column" disabled={disabled} inert={disabled}>
          {seats.map(seat => (
            <FailedSeat key={seat.memberId} seat={seat} providers={providers} draft={drafts.get(seat.memberId)}
              onChange={draft => changeSeat(seat.memberId, draft)} />
          ))}
        </fieldset>
        <p className="hint">
          Changes apply only to this run. {vision && 'Current briefs for unchanged seats are reused. '}
          Deliberation resumes at the failed phase when possible.
        </p>
        {invalid && <p className="hint hint--warn" role="status">Choose an available provider and enter a model for each replacement.</p>}
        {error && <p className="run-recovery__error" role="alert">Retry failed. {error}</p>}
        <div className="run-recovery__actions row">
          <Button variant="primary" size="sm" disabled={disabled || invalid} loading={pending} onClick={retry} devId="caq7dw4">
            {seats.length === 1 ? 'Retry failed seat' : 'Retry failed seats'}
          </Button>
          <span className="hint">{replacements.length ? `${replacements.length} of ${seats.length} changed` : 'Using original providers and models'}</span>
        </div>
      </section>
    </DevScope>
  )
}

export default RunRecovery
