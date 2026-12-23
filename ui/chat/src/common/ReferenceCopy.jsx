import { useEffect, useState } from 'react'
import copyText from './copyText.js'

const ReferenceCopy = ({ reference, label }) => {
  const [status, setStatus] = useState('')

  useEffect(() => {
    setStatus('')
  }, [reference])

  useEffect(() => {
    if (!status) return undefined
    const timeout = setTimeout(() => setStatus(''), 2500)
    return () => clearTimeout(timeout)
  }, [status])

  const copy = async event => {
    event.stopPropagation()
    try {
      await copyText(reference)
      setStatus('Copied')
    } catch {
      setStatus('Copy failed. Select the ID to copy it.')
    }
  }

  if (!reference) return null

  return (
    <div className="reference-copy row">
      <code className="reference-copy__id">{reference}</code>
      <button type="button" className="reference-copy__button" onClick={copy} aria-label={`Copy ${label} ID`} title={`Copy ${label} ID`}>
        Copy ID
      </button>
      {status && <span className="reference-copy__status" role="status">{status}</span>}
    </div>
  )
}

export default ReferenceCopy
