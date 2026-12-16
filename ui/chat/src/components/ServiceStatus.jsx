import { chatBase, chatMachine } from '../common/chatRoutes'
import { useEffect, useState } from 'react'
import { Badge, Card, CardHeader, CardSection, DevScope } from 'component-library'

const labels = {
  checking: 'Checking',
  ready: 'Ready',
  unavailable: 'Unavailable',
  unknown: 'Unknown',
}

const tones = {
  checking: 'neutral',
  ready: 'success',
  unavailable: 'danger',
  unknown: 'warning',
}

const ServiceStatus = () => {
  const [status, setStatus] = useState({ service: 'checking', database: 'checking' })

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const timeout = setTimeout(() => controller.abort(), 8000)

    const load = async () => {
      try {
        const response = await fetch(`${chatBase(chatMachine)}/healthz`, {
          signal: controller.signal,
          cache: 'no-store',
        })
        if (!response.ok && response.status !== 503) throw new Error('Health unavailable')
        const result = await response.json()
        if (result.name !== 'chat' || result.service !== 'ready' || !['ready', 'unavailable'].includes(result.database)) {
          throw new Error('Invalid health response')
        }
        if (active) setStatus({ service: result.service, database: result.database })
      } catch {
        if (active) setStatus({ service: 'unavailable', database: 'unknown' })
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
  }, [])

  return (
    <DevScope id="425z782" state={{ service: status.service, database: status.database }}>
      <section className="chatgpt__status" aria-label="Readiness" aria-live="polite">
        <Card>
          <CardHeader>Connection status</CardHeader>
          <CardSection>
            <div className="column card-section">
              <div className="row">
                <span>Service</span>
                <Badge variant={tones[status.service]} size="small">{labels[status.service]}</Badge>
              </div>
              <div className="row">
                <span>Database</span>
                <Badge variant={tones[status.database]} size="small">{labels[status.database]}</Badge>
              </div>
              <p className="chatgpt__hint">Status is checked when this page opens. Reload to check again.</p>
            </div>
          </CardSection>
        </Card>
      </section>
    </DevScope>
  )
}

export default ServiceStatus
