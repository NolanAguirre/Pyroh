module.exports = {
  templates: {
    countPhases: {
      name: 'Decompose: count phases',
      group: 'decompose',
      description: 'First decompose step. Asks for the number of phases as JSON.',
      activation: { kind: 'Workflow step', condition: 'Decompose: count the phases once, before planning and execution.' },
      usedBy: ['plugins/decompose/workflow.js count step'],
      vars: [{ name: 'sourcePlan', description: 'Full text of the top-level plan.' }],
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
      group: 'decompose',
      description: 'Runs once per phase in plan mode. Writes a self-contained plan for the executor.',
      activation: { kind: 'Workflow step', condition: 'Decompose: plan each phase in plan mode.' },
      usedBy: ['plugins/decompose/workflow.js plan step'],
      vars: [
        { name: 'currentPhase', description: 'Phase number, starting at 1.' },
        { name: 'totalPhases', description: 'Phase count from the count step.' },
        { name: 'sourcePlan', description: 'Full text of the top-level plan.' },
      ],
      template: `Create a plan for phase {{currentPhase}}/{{totalPhases}}.

Phases before {{currentPhase}} are already implemented in the working tree; do not re-plan or re-verify them unless this phase depends on them.
A separate agent with no access to this conversation will execute your plan. Make it self-contained: include the ground rules, file paths and decisions it needs. Do not implement it.

Top-level plan:

{{sourcePlan}}
`,
    },
    executePhase: {
      name: 'Decompose: execute phase',
      group: 'decompose',
      description: 'Runs once per phase in agent mode with the plan from the plan step.',
      activation: { kind: 'Workflow step', condition: 'Decompose: execute each phase in agent mode.' },
      usedBy: ['plugins/decompose/workflow.js execute step'],
      vars: [{ name: 'planBody', description: 'Contents of the phase plan.md.' }],
      template: `Execute this plan. It was written by a separate planning agent; you have no other context.

{{planBody}}
`,
    },
  },
}
