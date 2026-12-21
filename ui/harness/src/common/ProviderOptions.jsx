import { useProviderGroups } from './providerVisibility'
import { providerLabel } from './providers'

const unavailable = item => item.implemented === false || Boolean(item.error)

const ProviderOptions = ({ providers, selected, isUnavailable = unavailable }) => {
  const { main, more } = useProviderGroups(providers, selected)
  const option = item => {
    const disabled = isUnavailable(item)
    const label = item.displayName || item.label || item.name || providerLabel(item.id)
    return <option key={item.id} value={item.id} disabled={disabled}>{label}{disabled ? ' (unavailable)' : ''}</option>
  }

  return (
    <>
      {main.map(option)}
      {more.length > 0 && <optgroup label="More">{more.map(option)}</optgroup>}
    </>
  )
}

export default ProviderOptions
