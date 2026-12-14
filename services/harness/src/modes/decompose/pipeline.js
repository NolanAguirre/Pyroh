const { pipeline, parsePhaseCount } = require('../../plugins/decompose/steps')
const runtime = require('../../plugins/decompose/pipeline')

const onceSteps = () => pipeline.once
const eachPhaseSteps = () => pipeline.eachPhase
const nextProgress = (currentPhase, currentStep, totalPhases) =>
  runtime.nextProgress(pipeline, currentPhase, currentStep, totalPhases)

module.exports = {
  STEPS: [
    ...onceSteps().map((step) => ({ ...step, when: 'once' })),
    ...eachPhaseSteps().map((step) => ({ ...step, when: 'eachPhase' })),
  ],
  onceSteps,
  eachPhaseSteps,
  promptFor: runtime.promptFor,
  promptForWithProvenance: runtime.promptForWithProvenance,
  parsePhaseCount,
  parseStepOutput: runtime.parseStepOutput,
  nextProgress,
  shouldSkip: runtime.shouldSkip,
}
