import { useState } from 'react'
import { Button } from 'component-library'
import { providerChoices } from './providers'
import { useProviderGroups } from './providerVisibility'
import './ProviderPicker.css'

const ProviderPicker = ({ providers = [], value, onChange, disabled = false, label = 'Provider' }) => {
  const { main, more } = useProviderGroups(providerChoices, value)
  const [expanded, setExpanded] = useState(false)

  const providerButton = entry => {
    const provider = providers.find(item => item.id === entry.id)
    const unavailable = !provider || provider.implemented === false
    const title = unavailable ? `${entry.label} (unavailable)` : entry.label

    return (
      <Button
        key={entry.id}
        type="button"
        variant="ghost"
        className="provider-picker__button"
        aria-label={title}
        aria-pressed={value === entry.id}
        title={title}
        disabled={disabled || unavailable}
        onClick={() => {
          setExpanded(false)
          if (value !== entry.id) onChange(entry.id)
        }}
      >
        <span className={`provider-picker__icon provider-picker__icon--${entry.id}`} aria-hidden="true" />
        <span className="provider-picker__label" aria-hidden="true">{entry.label}</span>
      </Button>
    )
  }

  const buttons = main.map(providerButton)
  if (more.length) {
    buttons.push(
      <Button
        key="more"
        type="button"
        variant="ghost"
        className="provider-picker__button provider-picker__button--more"
        aria-expanded={expanded}
        disabled={disabled}
        onClick={() => setExpanded(previous => !previous)}
      >
        {expanded ? 'Less' : 'More'}
      </Button>
    )
    if (expanded) buttons.push(...more.map(providerButton))
  }

  return <div className="provider-picker" role="group" aria-label={label}>{buttons}</div>
}

export default ProviderPicker
