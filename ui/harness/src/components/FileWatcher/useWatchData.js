import { useEffect, useState } from 'react'

const useWatchData = (load, interval) => {
  const [state, setState] = useState({ loading: true })
  const [revision, setRevision] = useState(0)
  const refresh = () => setRevision(value => value + 1)

  useEffect(() => {
    if (!load) return
    const controller = new AbortController()
    const { signal } = controller
    let timer
    const read = async () => {
      setState(current => ({ ...current, loading: true }))
      try {
        const data = await load(signal)
        if (!signal.aborted) setState({ data, loading: false })
      } catch (error) {
        if (!signal.aborted) setState(current => ({ ...current, error: error.message, loading: false }))
      } finally {
        if (interval && !signal.aborted) timer = window.setTimeout(read, interval)
      }
    }
    read()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [load, revision, interval])

  return { ...state, refresh }
}

export default useWatchData
