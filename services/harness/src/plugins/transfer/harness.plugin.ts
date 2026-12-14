import { definePlugin, type PluginDefinition } from 'harness/sdk'

export default definePlugin({
  manifest: { id: 'transfer', version: '1.0.0', sdkVersion: 1 },
  modelSettings: [{
    id: 'target',
    label: 'Move chat',
    description: 'Where a chat goes when it is moved without choosing a target, such as from a failed turn. Pick a provider other than the one you usually run.',
    group: 'Move chat',
    allowInherit: false,
    default: { provider: 'claude', model: null },
  }],
  getModes: () => [{
    id: 'transfer',
    modelSetting: 'target',
    interaction: 'transfer',
    label: 'Move chat',
    hint: 'Copies this chat’s whole transcript, with tool calls and results, into a new chat on the provider and model you choose.',
    base: 'agent',
    newSession: true,
    promptOptional: true,
    steerable: false,
    sendLabel: 'Move chat',
    placeholder: 'Optional first message for the moved chat…',
    launch: (ctx, api) => {
      if (ctx.options.runAfterSessionId) {
        throw Object.assign(new Error('Move chat cannot be scheduled with run after'), { status: 400 })
      }
      return api.sessions.transfer(ctx.sourceSession.id, {
        prompt: ctx.prompt,
        images: ctx.options.images,
        promptProvenance: ctx.promptProvenance,
        provider: ctx.options.provider,
        model: ctx.options.model,
        codex: ctx.options.codex,
        grok: ctx.options.grok,
        claude: ctx.options.claude,
      })
    },
  }],
} satisfies PluginDefinition)
