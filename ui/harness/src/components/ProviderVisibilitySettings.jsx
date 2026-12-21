import { useState } from 'react'
import { FormToggle } from 'component-library'
import { providerChoices } from '../common/providers'
import { setProviderEnabled, useDisabledProviders } from '../common/providerVisibility'
import '../common/ProviderPicker.css'

const ProviderVisibilitySettings = () => {
  const disabled = useDisabledProviders()
  const [error, setError] = useState('')

  const change = (id, enabled) => {
    try {
      setProviderEnabled(id, enabled)
      setError('')
    } catch {
      setError('Could not save provider preferences in this browser.')
    }
  }

  return (
    <div className="provider-visibility column">
      {providerChoices.map(({ id, label }) => (
        <label key={id} className="provider-visibility__row row ui-settings__card">
          <span className={`provider-picker__icon provider-picker__icon--${id}`} aria-hidden="true" />
          <span className="provider-visibility__label">{label}</span>
          <FormToggle
            aria-label={`Show ${label} in the main provider list`}
            field={{ value: !disabled.has(id), onChange: event => change(id, event.target.checked) }}
          />
        </label>
      ))}
      {error && <p className="hint hint--error" role="alert">{error}</p>}
    </div>
  )
}

export default ProviderVisibilitySettings
