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
    analytics: { version: 1, report: context => require('./report')(context) },
    createRuntime: host => require('./runtime')(host),
  }],
} satisfies PluginDefinition)
