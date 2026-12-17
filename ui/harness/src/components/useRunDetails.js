import { useEffect, useState } from 'react'

const useRunDetails = (getRun, id, { revision = 0, onLoad } = {}) => {
  const [run, setRun] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    setRun(null)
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
  }, [getRun, id, revision, onLoad])

  return { run: run?.id === id ? run : null, error }
}

export default useRunDetails
