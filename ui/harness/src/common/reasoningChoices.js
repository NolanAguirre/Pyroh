export const reasoningChoices = model => [
  { value: '', displayValue: model?.defaultReasoningEffort ? `Built-in (${model.defaultReasoningEffort})` : 'Built-in' },
  ...(model?.supportedReasoningEfforts || []).map(({ reasoningEffort }) => ({
    value: reasoningEffort,
    displayValue: reasoningEffort,
  })),
]
