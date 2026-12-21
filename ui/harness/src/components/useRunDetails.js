import { useEffect, useState } from 'react'

const useRunDetails = (getRun, id, { onLoad, parentStatus } = {}) => {
  const [run, setRun] = useState(null)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)

  const refreshRun = current => {
    if (current) {
      setRun(current)
      onLoad?.(current)
    }
    setRevision(value => value + 1)
  }

  useEffect(() => {
    setRun(previous => previous?.id === id ? previous : null)
    setError('')
    if (!id) return
    const controller = new AbortController()
    let timer
    const load = async () => {
      try {
        const { run: current } = await getRun(id, { signal: controller.signal })
        if (controller.signal.aborted) return
        setRun(current)
        setError('')
        onLoad?.(current)
        if (current.status === 'running') timer = setTimeout(load, 1500)
      } catch (cause) {
        if (controller.signal.aborted) return
        setError(cause.message)
        timer = setTimeout(load, 5000)
      }
    }
    load()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [getRun, id, revision, onLoad, parentStatus])

  return { run: run?.id === id ? run : null, error, refreshRun }
}

export default useRunDetails
