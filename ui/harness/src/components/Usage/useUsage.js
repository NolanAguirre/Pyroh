import { useEffect, useState } from 'react'
import { useWorkspaceApi } from '../../common/workspaceApi'

export const defaultRange = () => {
  const end = new Date()
  const start = new Date(end)
  start.setUTCDate(end.getUTCDate() - 29)
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) }
}

export const rangeError = ({ start, end }) => {
  const parse = (value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN
    const date = new Date(`${value}T00:00:00Z`)
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date.getTime() : NaN
  }
  const first = parse(start)
  const last = parse(end)
  if (!Number.isFinite(first) || !Number.isFinite(last)) return 'Choose valid start and end dates.'
  if (last < first) return 'End date must be on or after start date.'
  if (end > new Date().toISOString().slice(0, 10)) return 'End date cannot be in the future.'
  if ((last - first) / 86400000 + 1 > 366) return 'Choose at most 366 days, including both dates.'
  return ''
}

const useUsage = () => {
  const api = useWorkspaceApi()
  const [request, setRequest] = useState(() => ({ ...defaultRange(), refresh: false }))
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [now, setNow] = useState(Date.now)

  useEffect(() => {
    const clock = window.setInterval(() => setNow(Date.now()), 60000)
    return () => window.clearInterval(clock)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    setData(null)
    api.getUsage({ ...request, signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return
        setData(result)
        setNow(Date.now())
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message || 'Could not load usage.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [request])

  const load = (range, refresh = false) => setRequest({ ...range, refresh })
  return { data, loading, error, now, range: request, load }
}

export default useUsage
