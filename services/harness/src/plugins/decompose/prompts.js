module.exports = {
  templates: {
    countPhases: {
      name: 'Decompose: count phases',
      template: `You are counting implementation phases in a top-level plan.

Read the plan below and decide how many sequential phases (todos/tasks/phases/steps/stages) it contains. Do not count the todos at the bottom of the plan.
Return JSON only, with no markdown fences and no commentary:

{"count": N}

count must be a positive integer.

Top-level plan:

{{sourcePlan}}
`,
    },
    planPhase: {
      name: 'Decompose: plan phase',
      template: `Create a plan for phase {{currentPhase}}/{{totalPhases}}.

Phases before {{currentPhase}} are already implemented in the working tree; do not re-plan or re-verify them unless this phase depends on them.
A separate agent with no access to this conversation will execute your plan. Make it self-contained: include the ground rules, file paths and decisions it needs. Do not implement it.

Top-level plan:

{{sourcePlan}}
`,
    },
    executePhase: {
      name: 'Decompose: execute phase',
      template: `Execute this plan. It was written by a separate planning agent; you have no other context.

{{planBody}}
`,
    },
  },
}
