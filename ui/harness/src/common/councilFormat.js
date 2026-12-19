import { statusLabel } from './visionModeFormat'

const stages = {
  answer: 'Independent answers',
  match: 'Matching proposals to past decisions',
  review: 'Proposal reviews',
  clarify: 'Questions and answers',
  investigate: 'Investigation',
  vote: 'Proposal votes',
  proposal: 'Combined proposal',
  ballot: 'Ratification',
}

export const councilStage = phase => {
  const match = /^(vote|proposal|ballot)_(\d+)$/.exec(phase)
  if (match) return `${stages[match[1]]} · round ${match[2]}`
  return stages[phase] || statusLabel(phase)
}

export const decisionSummary = resolutions => ['approve', 'defer', 'deny']
  .map(outcome => `${resolutions.filter(item => item.outcome === outcome).length} ${outcome}`)
  .join(' · ')
