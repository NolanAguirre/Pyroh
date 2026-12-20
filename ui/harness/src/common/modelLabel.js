// Rank model families independently of the provider, version and reasoning effort.
const families = [
  [/\b(astra|fable|mythos|carbon|argon|wonder)\b/i, 'XL'],
  [/\b(sol|opus|neon)\b/i, 'LG'],
  [/\b(terra|tera|sonnet|helium|mini|muse-spark)\b/i, 'M'],
  [/\b(luna|haiku|hydrogen|nano|ember|flash-lite)\b/i, 'SM'],
  [/^gemini-pro-orchestrator$/i, 'XL'], // Carbon planner
  [/^gemini-.*\bpro\b/i, 'LG'],
  [/^(gemini|glm|deepseek)-.*\bflash\b/i, 'M'],
  [/^grok-4\.7\b/i, 'XL'],
  [/^(grok-4\.|gpt-5\.|composer-|kimi-|glm-)/i, 'LG'],
]

export const modelLabel = model => {
  const id = typeof model === 'string' ? model : model?.id
  const label = model?.displayName || model?.label || id
  if (!id) return label
  const rank = families.find(([pattern]) => pattern.test(id))?.[1]
  return rank ? `${label} (${rank})` : label
}
