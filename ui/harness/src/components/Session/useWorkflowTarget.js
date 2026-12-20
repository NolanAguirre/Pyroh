import { useEffect, useState } from 'react'
import api from '../../api/index.js'
import { providerLabel, providerModeError } from '../../common/providers'
import { modelLabel } from '../../common/modelLabel'

const parentTarget = (session) => {
  const configuration = session?.providerConfiguration
  const inherited = session?.fork?.sourceConfiguration
  const model = session?.model && session.model !== 'default' ? session.model
    : (configuration?.provider === session?.provider && configuration?.settings?.model)
      || (inherited?.provider === session?.provider && inherited?.settings?.model) || session?.model || null
  return { provider: session?.provider, model }
}

const describeTarget = (target, providers) => {
  if (!target?.provider) return 'Unavailable'
  const provider = providers.find(item => item.id === target.provider)
  const model = provider?.models?.find(item => item.id === target.model)
  return `${provider?.displayName || provider?.label || provider?.name || providerLabel(target.provider)} · ${modelLabel(model || target.model) || 'Provider default'}`
}

const useWorkflowTarget = ({ active, session, providers, enabled, isFork }) => {
  const settingId = enabled ? active?.modelSetting : null
  const summarizing = settingId === 'new-chat:summary'
  const workspaceId = session?.workspaceId
  const scope = JSON.stringify([session?.id, workspaceId, active?.id, settingId])
  const [selection, setSelection] = useState(null)
  const [loaded, setLoaded] = useState(null)
  const [revision, setRevision] = useState(0)
  const reload = () => setRevision(previous => previous + 1)

  useEffect(() => {
    setSelection(null)
  }, [scope])

  useEffect(() => {
    if (!settingId || !workspaceId) return undefined
    let cancelled = false
    setLoaded({ workspaceId, settingId, loading: true })
    api.getModelSettings(workspaceId)
      .then(data => {
        if (!cancelled) setLoaded({ workspaceId, settingId, data })
      })
      .catch(error => {
        if (!cancelled) setLoaded({ workspaceId, settingId, error: error.message || 'Could not load workflow defaults.' })
      })
    return () => { cancelled = true }
  }, [workspaceId, settingId, revision])

  useEffect(() => {
    if (!settingId) return undefined
    const refresh = () => setRevision(previous => previous + 1)
    window.addEventListener('focus', refresh)
    window.addEventListener('harness:model-settings-changed', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener('harness:model-settings-changed', refresh)
    }
  }, [settingId])

  const current = loaded?.workspaceId === workspaceId && loaded?.settingId === settingId ? loaded : null
  const descriptor = current?.data?.settings?.find(item => item.id === settingId)
  const inherited = parentTarget(session)
  const configured = descriptor?.value || descriptor?.default
  const permitted = id => (!isFork || id === session?.provider)
    && (!descriptor?.supportedProviders || descriptor.supportedProviders.includes(id))
    && !providerModeError(id, active?.base)
    && !providerModeError(id, descriptor?.mode)
  const canInherit = permitted(inherited.provider) && !(summarizing && ['grok', 'google'].includes(inherited.provider))
  const inheritDefault = configured?.model === 'inherit' && canInherit
  const resolvedDefault = inheritDefault ? inherited : configured?.model === 'inherit' ? descriptor.default : configured
  const choice = selection?.scope === scope ? selection.choice : 'default'
  const selected = selection?.scope === scope ? selection : null
  const allowedProviders = providers.filter(provider => permitted(provider.id))
  const explicit = choice === 'inherit' ? { model: 'inherit' }
    : choice === 'custom' ? { provider: selected?.provider, model: selected?.model || null } : {}
  const resolved = choice === 'default' ? resolvedDefault : choice === 'inherit' ? inherited : explicit
  const provider = providers.find(item => item.id === resolved?.provider)
  const allowed = allowedProviders.some(item => item.id === resolved?.provider)
  const error = !settingId || !resolved ? ''
    : isFork && resolved.provider !== session?.provider
      ? 'Native forks must keep the parent provider. Choose Inherit parent or a model from the parent provider.'
      : !allowed ? `${resolved.provider || 'This provider'} is unavailable for this mode. Choose another target.`
        : provider?.implemented === false || provider?.error ? provider.error || `${resolved.provider} is unavailable.` : ''
  const defaultLabel = resolvedDefault
    ? `${inheritDefault ? 'Inherit parent · ' : ''}${describeTarget(resolvedDefault, providers)}` : ''
  const defaultName = summarizing ? 'Default summarizer' : 'Workflow default'
  const notice = current?.loading || !current ? `Loading ${defaultName.toLowerCase()}…`
    : current.error ? `Could not load ${defaultName.toLowerCase()}: ${current.error} The server will still apply the saved setting.`
      : !descriptor ? `${defaultName} is unavailable. The server will resolve it when you send.`
        : `${defaultName}: ${defaultLabel}`

  const choose = next => {
    const seed = resolvedDefault?.provider && allowedProviders.some(item => item.id === resolvedDefault.provider)
      ? resolvedDefault : allowedProviders.some(item => item.id === inherited.provider) ? inherited
        : { provider: allowedProviders.find(item => item.implemented !== false && !item.error)?.id || '', model: null }
    setSelection({ scope, choice: next, provider: seed.provider, model: seed.model })
  }

  return {
    enabled: Boolean(settingId),
    summarizing,
    choice,
    choose,
    allowInherit: Boolean(descriptor?.allowInherit) && canInherit,
    providers: allowedProviders,
    provider: selected?.provider || '',
    model: selected?.model || '',
    onProvider: value => setSelection({ scope, choice: 'custom', provider: value, model: null }),
    onModel: value => setSelection(previous => ({ ...previous, scope, choice: 'custom', model: value || null })),
    explicit,
    // The saved setting, resolved against the parent when it inherits.
    defaultTarget: descriptor && resolvedDefault?.provider ? resolvedDefault : null,
    defaultLabel: descriptor && resolvedDefault?.provider ? describeTarget(resolvedDefault, providers) : '',
    error,
    notice,
    inheritLabel: `Inherit parent: ${describeTarget(inherited, providers)}`,
    loadError: Boolean(current?.error),
    reload,
  }
}

export default useWorkflowTarget
