import { definePlugin, type PluginDefinition } from 'harness/sdk'

export default definePlugin({
  manifest: { id: 'council', version: '1.0.0', sdkVersion: 1 },
  modelSettings: [{
    id: 'match',
    label: 'Match Council proposals',
    description: 'Find independent rediscoveries of ideas in the workspace decision history.',
    group: 'Council',
    allowInherit: false,
    mode: 'ask',
    default: { provider: 'codex', model: 'gpt-6-luna', codex: { reasoningEffort: 'low', sandbox: 'read-only' } },
  }],
  getModes: () => [{
    id: 'council',
    label: 'Council',
    hint: 'Propose ideas independently, review them together and ratify a shared response.',
    base: 'ask',
    surfaces: ['panel'],
    delegationEligible: false,
    steerable: false,
    snapshot: false,
    agentTools: [{
      name: 'council_ask',
      description: 'Before asking the user about an unresolved choice, consult Council when workspace evidence may answer it. Follow a resolve recommendation only within existing scope and permissions. On escalate, ask the proposed question. On hold, pause the affected work. Council cannot grant approval or expand scope. Use kanban_add_blocker for actual Kanban blockers and the existing Epic preparation or worker handoff for Epic blockers.',
      inputSchema: {
        type: 'object',
        properties: {
          question: { type: 'string', minLength: 1, maxLength: 4000, description: 'One self-contained question you would otherwise ask the user.' },
          context: { type: 'string', minLength: 1, maxLength: 16000, description: 'Relevant evidence, user constraints, options and tradeoffs. Omit secrets.' },
        },
        required: ['question'],
        additionalProperties: false,
      },
      operation: 'deliberateAgentQuestion',
    }],
    analytics: { version: 1, report: context => require('./report')(context) },
    createRuntime: host => require('./runtime')(host),
  }],
} satisfies PluginDefinition)
