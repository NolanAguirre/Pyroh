const prompts = require('../../prompts')

const promptFor = (step, vars, provider, context = {}) =>
  prompts.render(step.promptKey, vars, provider, context)

const promptForWithProvenance = (step, vars, provider, context = {}, metadata) =>
  prompts.renderWithProvenance(step.promptKey, { ...vars,
    sourcePlan: require('../../prompt/provenance').supplied(vars.sourcePlan, metadata),
  }, provider, context, metadata)

const parseStepOutput = (step, text) => {
  if (step.parse == null) return null
  if (typeof step.parse !== 'function') throw new Error(`pipeline step ${step.id}: parse must be a function`)
  return step.parse(text)
}

// Advance the persisted phase cursor using the plugin's declared order.
const nextProgress = (pipeline, currentPhase, currentStep, totalPhases) => {
  const { once, eachPhase: each } = pipeline
  if (currentPhase === 0) {
    const idx = once.findIndex((step) => step.id === currentStep)
    if (idx >= 0 && idx < once.length - 1) {
      return { currentPhase: 0, currentStep: once[idx + 1].id }
    }
    if (!each.length) return { currentPhase: totalPhases || 0, currentStep: 'done' }
    return { currentPhase: 1, currentStep: each[0].id }
  }
  const idx = each.findIndex((step) => step.id === currentStep)
  if (idx >= 0 && idx < each.length - 1) {
    return { currentPhase, currentStep: each[idx + 1].id }
  }
  if (each.length && currentPhase < totalPhases) {
    return { currentPhase: currentPhase + 1, currentStep: each[0].id }
  }
  return { currentPhase: totalPhases, currentStep: 'done' }
}

const shouldSkip = (resume, currentPhase, currentStep, itemPhase, itemStepId, order) => {
  if (!resume) return false
  if (currentStep === 'done') return true
  if (currentPhase == null && currentStep == null) return false
  if (itemPhase < (currentPhase || 0)) return true
  if (itemPhase > (currentPhase || 0)) return false
  const currentIdx = order.findIndex((step) => step.id === currentStep)
  const itemIdx = order.findIndex((step) => step.id === itemStepId)
  if (currentIdx === -1) return false
  return itemIdx < currentIdx
}

module.exports = { promptFor, promptForWithProvenance, parseStepOutput, nextProgress, shouldSkip }
