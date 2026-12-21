import { modelLabel } from './modelLabel'

// Text helpers shared by the Vision mode components.
export const statusLabel = (status) => String(status || 'unknown').replaceAll('_', ' ')

export const cycleProgress = ({ cycle, cycleCount, completeVision }) => (
  completeVision ? `${cycle ?? 0} · Complete vision` : `${cycle ?? 0} of ${cycleCount ?? 'unknown'}`
)

// Agent output is normally text; anything else is shown as JSON.
export const asText = (value) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2))

export const hasText = (value) => value !== null && value !== undefined && value !== ''

export const formatTime = (value) => {
  const date = new Date(value)
  return value && !Number.isNaN(date.getTime()) ? date.toLocaleString() : 'unknown time'
}

export const targetLabel = (target) => `${target?.provider || 'unknown provider'} / ${modelLabel(target?.model) || 'unknown model'}`
