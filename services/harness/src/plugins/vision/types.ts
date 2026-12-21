import type { JsonValue, Workspace } from 'harness/sdk'

export interface CycleMember {
  id: string
  provider: string
  model: string
}

export interface CycleUserInput {
  cycle: number
  answer: string
  questions?: JsonValue
}

export interface CycleContext {
  workspace: Workspace
  cycle: number
  cycleCount: number
  completeVision: boolean
  userInput: CycleUserInput[]
  earlier: { cycle: number, step: string }[]
}
