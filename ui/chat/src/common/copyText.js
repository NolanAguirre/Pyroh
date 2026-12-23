const copySelection = text => {
  const active = document.activeElement
  const selection = window.getSelection()
  const ranges = Array.from({ length: selection?.rangeCount ?? 0 }, (_, index) => selection.getRangeAt(index))
  const field = document.createElement('textarea')
  field.className = 'clipboard__field'
  field.readOnly = true
  field.value = text
  document.body.appendChild(field)

  try {
    field.focus({ preventScroll: true })
    field.select()
    if (!document.execCommand('copy')) throw new Error('Copy failed')
  } finally {
    field.remove()
    active?.focus({ preventScroll: true })
    selection?.removeAllRanges()
    ranges.forEach(range => selection.addRange(range))
  }
}

const copyText = async text => {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    copySelection(text)
  }
}

export default copyText
