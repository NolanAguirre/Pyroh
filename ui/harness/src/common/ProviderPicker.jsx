import { Button } from 'component-library'
import './ProviderPicker.css'

const PROVIDERS = [
  { id: 'claude', label: 'Claude' },
  { id: 'codex', label: 'GPT (Codex)' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'grok', label: 'Grok' },
]

const ProviderPicker = ({ providers = [], value, onChange, disabled = false, label = 'Provider' }) => {
  return (
    <div className="provider-picker" role="group" aria-label={label}>
      {PROVIDERS.map((entry) => {
        const provider = providers.find((item) => item.id === entry.id)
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
              if (value !== entry.id) onChange(entry.id)
            }}
          >
            <span className={`provider-picker__icon provider-picker__icon--${entry.id}`} aria-hidden="true" />
            <span className="provider-picker__label" aria-hidden="true">{entry.label}</span>
          </Button>
        )
      })}
    </div>
  )
}

export default ProviderPicker
