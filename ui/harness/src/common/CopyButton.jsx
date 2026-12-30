import { useEffect, useState } from 'react'
import './CopyButton.css'

const copyViaSelection = (text) => {
  const active = document.activeElement
  const selection = window.getSelection()
  const ranges = Array.from({ length: selection?.rangeCount ?? 0 }, (_, index) => selection.getRangeAt(index))
  const field = document.createElement('textarea')
  field.className = 'copy-button__field'
  field.readOnly = true
  field.value = text
  document.body.appendChild(field)
  try {
    field.focus({ preventScroll: true })
    field.select()
    return document.execCommand?.('copy') === true
  } finally {
    field.remove()
    active?.focus?.({ preventScroll: true })
    selection?.removeAllRanges()
    ranges.forEach((range) => selection.addRange(range))
  }
}

const copyText = async (text) => {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return copyViaSelection(text)
  }
}

const CopyButton = ({ text, getText, writeText = copyText, label = 'Copy text', className, disabled = false }) => {
  const [result, setResult] = useState(null)

  useEffect(() => {
    setResult(null)
  }, [getText])

  useEffect(() => {
    if (!result) return
    const timeout = setTimeout(() => setResult(null), 2000)
    return () => clearTimeout(timeout)
  }, [result])

  const copy = async () => {
    try {
      const value = getText ? getText() : text
      const copied = value && await writeText(value)
      setResult(copied ? 'Copied' : 'Copy failed')
    } catch {
      setResult('Copy failed')
    }
  }

  return (
    <button
      type="button"
      className={className}
      disabled={disabled}
      aria-label={result ?? label}
      title={result ?? label}
      onClick={copy}
    >
      <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {result === 'Copied' ? <polyline points="20 6 9 17 4 12" /> : result === 'Copy failed' ? <path d="M5 5L19 19M19 5L5 19" /> : (
          <>
            <rect x="9" y="9" width="13" height="13" rx="2" />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </>
        )}
      </svg>
    </button>
  )
}

export default CopyButton
