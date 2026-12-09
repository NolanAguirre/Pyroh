import { useEffect, useState } from 'react'
import { Badge, Panel } from '../common/Primitives.jsx'

const labels = {
  checking: 'Checking',
  connected: 'Connected',
  unavailable: 'Unavailable',
  unknown: 'Unknown',
}

const tones = {
  checking: 'neutral',
  connected: 'success',
  unavailable: 'danger',
  unknown: 'neutral',
}

const ServiceStatus = ({ service }) => {
  const [status, setStatus] = useState({ api: 'checking', database: 'checking' })

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const timeout = setTimeout(() => controller.abort(), 8000)

    const load = async () => {
      try {
        const response = await fetch(`${import.meta.env.BASE_URL}api/healthz`, {
          signal: controller.signal,
          cache: 'no-store',
        })
        const result = await response.json()
        const connected = response.status === 200 && result.status === 'ok' && result.database === 'connected'
        const unavailable = response.status === 503 && result.status === 'unavailable' && result.database === 'unavailable'

        if (result.service !== service || (!connected && !unavailable)) {
          throw new Error('Unexpected health response')
        }

        if (active) setStatus({ api: connected ? 'connected' : 'unavailable', database: result.database })
      } catch {
        if (active) setStatus({ api: 'unavailable', database: 'unknown' })
      } finally {
        clearTimeout(timeout)
      }
    }

    load()

    return () => {
      active = false
      clearTimeout(timeout)
      controller.abort()
    }
  }, [service])

  return (
    <Panel title="Connection status">
      <div className="service-status column" role="status" aria-live="polite">
        <div className="service-status__row row">
          <span>API</span>
          <Badge tone={tones[status.api]}>{labels[status.api]}</Badge>
        </div>
        <div className="service-status__row row">
          <span>Database</span>
          <Badge tone={tones[status.database]}>{labels[status.database]}</Badge>
        </div>
        <p className="service-status__hint">Checked when this page opens. Reload to check again.</p>
      </div>
    </Panel>
  )
}

export default ServiceStatus
