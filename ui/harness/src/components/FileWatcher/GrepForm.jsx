import { useState } from 'react'
import { Button, FormInput } from 'component-library'

const GrepForm = ({ label, value, onSearch }) => {
  const [pattern, setPattern] = useState(value)

  return (
    <form className="file-watcher__search row" role="search" aria-label={label} onSubmit={event => {
      event.preventDefault()
      onSearch(pattern)
    }}>
      <FormInput type="text" aria-label={label} spellCheck={false} placeholder="Go regular expression" value={pattern} onChange={event => setPattern(event.target.value)} />
      <Button type="submit" size="sm" variant="secondary" disabled={!pattern}>{label}</Button>
      {(pattern || value) && (
        <Button type="button" size="sm" variant="ghost" onClick={() => {
          setPattern('')
          if (value) onSearch('')
        }}>Clear</Button>
      )}
    </form>
  )
}

export default GrepForm
