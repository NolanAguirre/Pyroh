import { useId } from 'react'
import { FormRange } from 'component-library'

const MIN = 12
const MAX = 24

const TextSize = ({ value, onChange, showValue = false }) => {
  const id = useId()
  const size = Number.isInteger(value) && value >= MIN && value <= MAX ? value : 15

  return (
    <label className="text-size column" htmlFor={id}>
      <span className="text-size__label">Text size</span>
      <FormRange
        min={MIN}
        max={MAX}
        step={1}
        showValue={showValue}
        aria-label="Text size"
        field={{
          name: id,
          value: size,
          onChange: event => onChange?.(event.target.value),
        }}
      />
    </label>
  )
}

export default TextSize
