import { useEffect, useMemo, useState } from 'react'
import './CacheTimer.css'

const DEFAULT_CACHE_WINDOW_MS = 30 * 60 * 1000
const WARNING_WINDOW_MS = 2 * 60 * 1000

const parseActivityAt = value => {
  if (value == null || value === '') return null
  const timestamp = value instanceof Date
    ? value.getTime()
    : typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Date.parse(value)
        : NaN

  if (!Number.isFinite(timestamp) || timestamp <= 0 || timestamp > 8640000000000000) return null
  return Math.min(timestamp, Date.now())
}

// lastActivityAt must come from provider/request activity, never conversation metadata.
const CacheTimer = ({ lastActivityAt, active = false, cacheWindowMs = DEFAULT_CACHE_WINDOW_MS }) => {
  const activityAt = useMemo(() => parseActivityAt(lastActivityAt), [lastActivityAt])
  const [now, setNow] = useState(() => Date.now())
  const windowMs = Number.isSafeInteger(cacheWindowMs) && cacheWindowMs > 0
    ? cacheWindowMs
    : DEFAULT_CACHE_WINDOW_MS

  useEffect(() => {
    if (activityAt === null) return
    setNow(Date.now())
    const interval = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(interval)
  }, [activityAt])

  const available = activityAt !== null
  const elapsedMs = available ? Math.max(0, now - activityAt) : 0
  const remainingMs = Math.max(0, windowMs - elapsedMs)
  const remainingSeconds = Math.ceil(remainingMs / 1000)
  const minutes = Math.floor(remainingSeconds / 60)
  const seconds = remainingSeconds % 60
  const tone = !available ? 'neutral' : remainingMs === 0 ? 'danger' : remainingMs <= WARNING_WINDOW_MS ? 'warning' : 'success'
  const status = !available ? 'Unavailable' : tone === 'danger' ? 'Estimate elapsed' : tone === 'warning' ? 'Ending soon' : 'Estimated'
  const tooltip = available
    ? 'Estimated prompt-cache time remaining from provider activity. Actual retention varies and is not guaranteed.'
    : 'No provider activity timestamp available. Cache timing is unavailable.'
  const pendingTooltip = active ? ' Waiting for reported provider activity before refreshing the estimate.' : ''

  return (
    <span className={`cache-timer cache-timer--${tone}`} title={`${tooltip}${pendingTooltip}`}>
      <span className="cache-timer__dot" aria-hidden="true" />
      <span className="cache-timer__label">Cache</span>
      {available && (
        <span
          className="cache-timer__countdown"
          role="timer"
          aria-live="off"
          aria-label={`Estimated prompt-cache time remaining: ${minutes} minutes, ${seconds} seconds`}
        >
          {minutes}:{String(seconds).padStart(2, '0')}
        </span>
      )}
      <span className="cache-timer__status" aria-live="polite">{status}</span>
      {active && <span className="cache-timer__pending">Request active</span>}
    </span>
  )
}

export default CacheTimer
