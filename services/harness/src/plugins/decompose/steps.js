const parsePhaseCount = (text) => {
  let raw = String(text || '').trim()
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) raw = fence[1].trim()
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('phase count: no JSON object in model output')
  }
  raw = raw.slice(start, end + 1)
  let data
  try {
    data = JSON.parse(raw)
  } catch (err) {
    throw new Error(`phase count: invalid JSON: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (typeof data.count !== 'number' || !Number.isFinite(data.count) || data.count < 1) {
    throw new Error('phase count: count must be a positive number')
  }
  return { count: Math.floor(data.count) }
}

const pipeline = {
  once: [{
    id: 'count',
    modelSetting: 'decompose:count',
    label: 'Count phases',
    agentMode: 'ask',
    promptKey: 'countPhases',
    outputSchema: {
      type: 'object',
      properties: { count: { type: 'integer', minimum: 1 } },
      required: ['count'],
      additionalProperties: false,
    },
    parse: parsePhaseCount,
    write: 'count-output.json',
  }],
  eachPhase: [{
    id: 'plan',
    modelSetting: 'decompose:plan',
    label: 'Plan',
    agentMode: 'plan',
    promptKey: 'planPhase',
    write: 'plan.md',
  }, {
    id: 'execute',
    modelSetting: 'decompose:execute',
    label: 'Execute',
    requiresPlan: true,
    agentMode: 'agent',
    promptKey: 'executePhase',
  }],
}

module.exports = { pipeline, parsePhaseCount }
