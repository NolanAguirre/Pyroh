import { useState } from 'react'
import { Button } from 'component-library'
import RunAnalyticsDialog from '../../common/RunAnalyticsDialog'

const RunAnalyticsAction = ({ workspaceId, modes, mode, groupId }) => {
  const [open, setOpen] = useState(false)
  const provider = modes?.find(entry => entry.id === mode)
  if (!workspaceId || !groupId || !modes) return null
  if (!provider?.analytics) return <span className="hint">Analytics unavailable for this mode in this workspace.</span>
  if (provider.analytics.version !== 1) return <span className="hint">Unsupported analytics version.</span>

  return (
    <>
      <Button type="button" size="sm" variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        Analytics
      </Button>
      {open && <RunAnalyticsDialog workspaceId={workspaceId} mode={mode} groupId={groupId} onClose={() => setOpen(false)} />}
    </>
  )
}

export default RunAnalyticsAction
