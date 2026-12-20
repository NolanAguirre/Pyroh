import { DropdownTypeahead, DropdownTypeaheadMenu, DropdownTypeaheadTrigger, fuzzyScore } from 'component-library'
import { modelLabel } from './modelLabel'

const filterModels = (options, query) => {
  const search = query.trim()
  if (!search) return options
  return options
    .map(option => ({ option, score: fuzzyScore(option.displayValue, search) ?? fuzzyScore(option.value, search) }))
    .filter(({ score }) => score !== null)
    .sort((a, b) => Number(b.option.favorite) - Number(a.option.favorite) || b.score - a.score)
    .map(({ option }) => option)
}

const ModelPicker = ({ id, provider, value, onChange, favorites = [], allowDefault = false }) => {
  const models = provider?.models || []
  const options = models.map(model => ({
    value: model.id,
    displayValue: modelLabel(model),
    favorite: favorites.includes(model.id),
  }))
  if (value && !models.some(model => model.id === value)) {
    options.unshift({ value, displayValue: modelLabel(value), favorite: favorites.includes(value) })
  }
  if (allowDefault) options.unshift({ value: '', displayValue: 'Provider default', favorite: false })
  options.sort((a, b) => Number(b.favorite) - Number(a.favorite))

  return (
    <DropdownTypeahead key={`${provider?.id}:${value || ''}`} filter filterOptions={filterModels}
      defaultValue={value || ''} options={options} change={onChange}>
      <DropdownTypeaheadTrigger id={id} aria-label="Model" placeholder="Select a model" />
      <DropdownTypeaheadMenu filterPlaceholder="Search models" />
    </DropdownTypeahead>
  )
}

export default ModelPicker
