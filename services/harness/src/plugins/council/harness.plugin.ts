import { definePlugin, type PluginDefinition } from 'harness/sdk'

export default definePlugin({
  manifest: { id: 'council', version: '1.0.0', sdkVersion: 1 },
  getModes: () => [{
    id: 'council',
    label: 'Council',
    hint: 'Have council members answer independently and vote on a shared response.',
    base: 'ask',
    surfaces: ['panel'],
    delegationEligible: false,
    steerable: false,
    snapshot: false,
    analytics: { version: 1, report: context => require('./report')(context) },
    createRuntime: host => require('./runtime')(host),
  }],
} satisfies PluginDefinition)
