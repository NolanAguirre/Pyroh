import { useState } from 'react'
import { Badge, Button, Card, CardHeader, CardSection, CheckboxDisplay, FormSearch, SelectDisplay } from 'component-library'
import { useWorkspaceApi } from '../../common/workspaceApi'
import McpEditor from './McpEditor'
import useMcpRegistry from './useMcpRegistry'
import './McpsView.css'

const listText = values => values?.length ? values.join(', ') : 'None'

const SettingsDetails = ({ settings }) => {
  return (
    <dl className="registry-mcp__details">
      {Object.entries(settings).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{Array.isArray(value) ? listText(value) : String(value)}</dd></div>)}
    </dl>
  )
}

const McpRegistry = ({ scope, scopeOptions, onScopeChange }) => {
  const api = useWorkspaceApi()
  const workspaceId = scope === '__global' ? null : scope
  const scopeName = workspaceId ? 'workspace' : 'global'
  const { data, loading, busy, error, notice, actionError, conflict, refresh, mutate } = useMcpRegistry(workspaceId)
  const [editor, setEditor] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const [query, setQuery] = useState('')
  const layer = data?.scopes?.find(item => item.scope === scopeName)
  const unavailable = loading || busy || conflict || Boolean(error || data?.error || layer?.error) || !layer?.revision
  const disabled = unavailable || Boolean(editor || deleting)
  const services = data?.services || []
  const needle = query.trim().toLowerCase()
  const visible = services.filter(service => [service.id, service.label, service.description, service.url, service.source, service.name,
    ...(service.effective.aliases || []), ...(service.effective.keywords || []), ...(service.effective.promptTriggers || [])]
    .filter(Boolean).some(value => value.toLowerCase().includes(needle)))

  const patch = (id, settings) => mutate(() => api.patchMcpSettings(workspaceId, { revision: layer.revision, settings: { [id]: settings } }))
  const editService = service => {
    const own = layer.services.find(item => item.id === service.localId)
    setEditor({ kind: 'service', existing: true, id: service.id, initial: own || {
      id: service.localId, url: service.url, label: service.label, description: service.description, ...service.default,
    } })
  }
  const saveEditor = async payload => {
    const saved = editor.kind === 'service'
      ? await mutate(() => api.putMcpService(workspaceId, payload.id, { revision: layer.revision, service: payload.service }))
      : await patch(editor.id, payload.settings)
    if (saved) setEditor(null)
  }
  const reload = () => {
    setEditor(null)
    setDeleting(null)
    refresh()
  }

  return (
    <section className="registry-mcp column" aria-label="MCP registry" aria-busy={loading || busy}>
      <div className="registry-mcp__heading row">
        <div className="registry-mcp__intro">
          <h3>MCPs</h3>
          <p className="hint">Registered plugin, built-in and user services. Changes apply on the next provider turn. Workspace settings override global settings.</p>
        </div>
        <div className="registry-mcp__actions row">
          <SelectDisplay aria-label="MCP workspace" selected={scope} options={scopeOptions} select={onScopeChange} disabled={busy || Boolean(editor || deleting)} />
          <Button size="sm" disabled={disabled} onClick={() => setEditor({ kind: 'service', existing: false, initial: {}, ids: services.map(service => service.id) })}>Add HTTP service</Button>
          <Button variant="secondary" size="sm" disabled={loading || busy || Boolean(editor) && !conflict} onClick={reload}>{loading ? 'Loading…' : conflict ? 'Reload and discard draft' : 'Refresh'}</Button>
        </div>
      </div>
      <FormSearch aria-label="Search MCP services" placeholder="Search services, aliases or keywords" disabled={busy || Boolean(editor || deleting)} field={{ value: query, onChange: event => setQuery(event.target.value) }} />
      {loading && <p className="hint" role="status">Loading MCP registry…</p>}
      {error && <p className="registry-mcp__error" role="alert">Could not load MCP registry: {error}</p>}
      {data?.error && <p className="registry-mcp__error" role="alert">{data.error}</p>}
      {(data?.sources || []).filter(source => source.error).map((source, index) => <p key={`${source.scope}:${source.source}:${index}`} className="registry-mcp__error" role="alert">{source.source}: {source.error}</p>)}
      {notice && <p className={actionError ? 'registry-mcp__error' : 'registry-mcp__notice'} role={actionError ? 'alert' : 'status'}>{notice}</p>}
      {editor && <McpEditor key={`${editor.kind}:${editor.id || 'new'}`} editor={editor} scope={scopeName} busy={busy} disabled={unavailable} onSave={saveEditor} onCancel={() => setEditor(null)} />}
      {!loading && !error && !data?.error && !visible.length && <p className="hint">{services.length ? 'No services match this search.' : 'No MCP services registered.'}</p>}
      <div className="registry-mcp__cards column">
        {visible.map(service => {
          const effective = service.effective
          const own = service.source === 'user' && layer?.services?.some(item => item.id === service.localId)
          const overridden = Object.hasOwn(layer?.settings || {}, service.id)
          return (
            <Card key={service.id}>
              <CardHeader>
                <div className="registry-mcp__actions row">
                  <strong>{service.label || service.id}</strong>
                  <Badge size="small">{service.source === 'builtin' ? 'Built-in' : service.source === 'user' ? 'User' : 'Plugin'}</Badge>
                  <Badge size="small">{effective.enabled ? 'Enabled' : 'Disabled'}</Badge>
                  {effective.alwaysInclude && <Badge size="small">Always included</Badge>}
                  {service.locked && <Badge size="small">Locked</Badge>}
                </div>
              </CardHeader>
              <CardSection>
                <div className="registry-mcp__section column">
                  <code>{service.id}</code>
                  {service.description && <p>{service.description}</p>}
                  <dl className="registry-mcp__details">
                    <div><dt>URL</dt><dd>{service.url || (service.dynamic ? `Assigned per ${service.dynamic}` : 'Not exposed')}</dd></div>
                    <div><dt>Source</dt><dd>{service.source} · {service.scope}{service.pluginVersion && ` · ${service.pluginVersion}`}</dd></div>
                    {service.file && <div><dt>File</dt><dd><code>{service.file}</code></dd></div>}
                    <div><dt>Provider server name</dt><dd><code>{service.name}</code></dd></div>
                    <div><dt>Aliases</dt><dd>{listText(effective.aliases)}</dd></div>
                    <div><dt>Keywords</dt><dd>{listText(effective.keywords)}</dd></div>
                    <div><dt>Prompt triggers</dt><dd>{listText(effective.promptTriggers)}</dd></div>
                    <div><dt>Prerequisites</dt><dd>{listText(service.requirements)}{service.available === false && ' · Unavailable'}</dd></div>
                  </dl>
                  {service.shadows && <p className="hint">This registration replaces the {service.shadows.scope} registration in this workspace.</p>}
                  {service.locked ? <p className="hint">Managed by Harness. Settings are locked.</p> : <div className="registry-mcp__actions row">
                    <CheckboxDisplay label="Enabled" checked={effective.enabled} disabled={disabled} toggle={() => patch(service.id, { enabled: !effective.enabled })} />
                    <CheckboxDisplay label="Always include" checked={effective.alwaysInclude} disabled={disabled} toggle={() => patch(service.id, { alwaysInclude: !effective.alwaysInclude })} />
                    <Button variant="secondary" size="sm" disabled={disabled} onClick={() => setEditor({ kind: 'settings', id: service.id, initial: effective })}>Edit settings</Button>
                    {overridden && <Button variant="secondary" size="sm" disabled={disabled} onClick={() => patch(service.id, null)}>Reset {scopeName} settings</Button>}
                    {service.source === 'user' && <>
                      <Button variant="secondary" size="sm" disabled={disabled} onClick={() => editService(service)}>{own ? 'Edit registration' : 'Customize in workspace'}</Button>
                      {own && <Button variant="secondary" size="sm" disabled={disabled} onClick={() => setDeleting(service.id)}>Delete registration</Button>}
                    </>}
                  </div>}
                  {deleting === service.id && <div className="registry-mcp__section column">
                    <p>Delete {service.id} from {scopeName}? Its settings in this scope will also be removed.{service.shadows ? ' The global registration will become effective again.' : ''}</p>
                    <div className="registry-mcp__actions row">
                      <Button size="sm" disabled={unavailable} onClick={async () => {
                        const saved = await mutate(() => api.deleteMcpService(workspaceId, service.localId, { revision: layer.revision }))
                        if (saved) setDeleting(null)
                      }}>{busy ? 'Deleting…' : 'Confirm delete'}</Button>
                      <Button variant="secondary" size="sm" disabled={busy} onClick={() => setDeleting(null)}>Cancel</Button>
                    </div>
                  </div>}
                  <details className="registry-mcp__inheritance">
                    <summary>Defaults and overrides</summary>
                    <strong>Registration defaults</strong>
                    <SettingsDetails settings={service.default || {}} />
                    {(service.overrides || []).map(override => <div key={override.scope}><strong>{override.scope} overrides</strong><SettingsDetails settings={override.value} /></div>)}
                    {!service.overrides?.length && <p className="hint">No scoped overrides.</p>}
                  </details>
                </div>
              </CardSection>
            </Card>
          )
        })}
      </div>
      {!!data?.orphanSettings?.length && <Card>
        <CardHeader>Settings for missing services</CardHeader>
        <CardSection>
          <div className="registry-mcp__section column">
            {data.orphanSettings.map(item => <div className="registry-mcp__actions row" key={`${item.scope}:${item.id}`}>
              <code>{item.id}</code><span>{item.scope}</span>
              {item.scope === scopeName && <Button variant="secondary" size="sm" disabled={disabled} onClick={() => patch(item.id, null)}>Remove settings</Button>}
            </div>)}
          </div>
        </CardSection>
      </Card>}
      {data && <details className="registry-mcp__inheritance">
        <summary>Configuration sources</summary>
        {(data.scopes || []).map(item => <div key={item.scope} className="registry-mcp__section column">
          <strong>{item.scope}</strong><code>{item.file}</code>
          {item.error && <p className="registry-mcp__error">{item.error}</p>}
        </div>)}
        {(data.sources || []).map((item, index) => <div key={`${item.scope}:${item.source}:${index}`} className="registry-mcp__section column">
          <span>{item.source} · {item.scope}</span><code>{item.file}</code>
          <span>{listText(item.services)}</span>
          {item.error && <p className="registry-mcp__error" role="alert">{item.error}</p>}
        </div>)}
      </details>}
    </section>
  )
}

const McpsView = props => {
  return <McpRegistry key={props.scope} {...props} />
}

export default McpsView
