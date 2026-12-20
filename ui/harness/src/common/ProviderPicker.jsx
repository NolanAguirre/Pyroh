import { Button } from 'component-library'
import { providerChoices } from './providers'
import './ProviderPicker.css'

const ProviderPicker = ({ providers = [], value, onChange, disabled = false, label = 'Provider' }) => {
  return (
    <div className="provider-picker" role="group" aria-label={label}>
      {providerChoices.map((entry) => {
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
