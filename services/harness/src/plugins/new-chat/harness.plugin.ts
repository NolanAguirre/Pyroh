import { definePlugin, type PluginDefinition } from 'harness/sdk'

export default definePlugin({
  manifest: { id: 'new-chat', version: '1.1.0', sdkVersion: 1 },
  modelSettings: [{
    id: 'summary',
    label: 'Compaction summarizer',
    description: 'Summarizes the transcript for New Chat and automatic compaction at 90% of the reported context window. The next chat keeps the original provider and model.',
    group: 'New chat',
    allowInherit: true,
    mode: 'plan',
    default: { provider: 'cursor', model: 'gpt-6.1-terra' },
  }],
  getModes: () => [{
    id: 'new-chat',
    modelSetting: 'summary',
    interaction: 'continuation',
    label: 'New chat',
    hint: 'Continue in a fresh chat with the same provider and model. This also happens automatically at 90% of the reported context window.',
    base: 'plan',
    steerable: false,
    promptOptional: true,
    sendLabel: 'Continue in new chat',
    placeholder: 'Optional focus for the handoff summary…',
    launch: (ctx, api) => api.sessions.compact(ctx.sourceSession.id, ctx.options),
  }],
} satisfies PluginDefinition)
