import { useState } from 'react'
import {
  Badge,
  Card,
  CardHeader,
  CardSection,
  CheckboxDisplay,
  Matrix,
} from 'component-library'
import { useWorkspaceApi } from '../../common/workspaceApi'
import { invalidateRegistry } from '../../useRegistry'
import { FilePath, Scope } from './shared'

const SourcesCard = ({ workspaceId, sources, loading, refresh }) => {
  const api = useWorkspaceApi()
  const [saving, setSaving] = useState(null)
  const [error, setError] = useState(null)

  const toggle = async ({ name, enabled }) => {
    setSaving(name)
    setError(null)
    try {
      await api.setBundledPluginEnabled(workspaceId, name, !enabled)
      invalidateRegistry(workspaceId)
      refresh()
    } catch (err) {
      setError(`Could not update ${name}: ${err.message}`)
    } finally {
      setSaving(null)
    }
  }

  return (
    <Card>
      <CardHeader>Plugins</CardHeader>
      <CardSection>
        {error && <p className="registry__error" role="alert">{error}</p>}
        <Matrix
          devId="r7s2n4p"
          rowDevId="r1s6k8q"
          className="registry__table"
          label="Plugins"
          rowLabel="Plugin"
          rows={sources.map((source) => ({ id: `${source.scope}:${source.name}`, ...source }))}
          columns={[
            { id: 'scope', title: 'Scope' },
            { id: 'modes', title: 'Modes' },
            { id: 'file', title: 'File' },
            { id: 'status', title: 'Status' },
          ]}
          renderRowHeader={(row) => row.name}
          renderCell={(row, column) => {
            if (column.id === 'scope') return <Scope scope={row.scope} />
            if (column.id === 'modes') return row.modes.length ? row.modes.join(', ') : <span className="hint">none</span>
            if (column.id === 'file') return <FilePath file={row.file} />
            const editable = workspaceId && row.scope === 'bundled' && typeof row.enabled === 'boolean'
            return (
              <>
                {editable && <CheckboxDisplay
                  label={saving === row.name ? 'Saving…' : 'Enabled'}
                  aria-label={`Enable ${row.name} in this workspace`}
                  checked={row.enabled}
                  disabled={loading || Boolean(saving)}
                  toggle={() => toggle(row)}
                />}
                {row.error
                  ? <span className="registry__error" title={row.error}>{row.error}</span>
                  : !editable && <Badge size="small" variant="success">loaded</Badge>}
              </>
            )
          }}
        />
        {!workspaceId && <p className="hint">Select a workspace to enable or disable bundled plugins.</p>}
        {!sources.some(source => ['global', 'workspace'].includes(source.scope)) && <p className="hint">No global or workspace plugins found.</p>}
      </CardSection>
    </Card>
  )
}

export default SourcesCard
