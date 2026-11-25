import { definePlugin, type PluginDefinition } from 'harness/sdk'

export default definePlugin({
  manifest: { id: 'fork', version: '1.1.0', sdkVersion: 1 },
  modelSettings: [{
    id: 'fork',
    label: 'Fork conversation',
    group: 'Fork',
    allowInherit: true,
    default: { model: 'inherit' },
  }],
  getModes: () => [{
    id: 'fork',
    modelSetting: 'fork',
    interaction: 'fork',
    label: 'Fork',
    hint: 'Starts an independent conversation from this chat’s full history, keeping its current mode and settings.',
    base: 'agent',
    newSession: true,
    steerable: false,
    sendLabel: 'Send to fork',
    placeholder: 'Start a fork from this conversation…',
    launch: (ctx, api) => {
      if (ctx.options.runAfterSessionId) {
        throw Object.assign(new Error('Fork cannot be scheduled with run after'), { status: 400 })
      }
      return api.sessions.fork(ctx.sourceSession.id, {
        prompt: ctx.prompt,
        images: ctx.options.images,
        forkRetryKey: ctx.options.forkRetryKey,
        promptProvenance: ctx.promptProvenance,
      })
    },
  }],
} satisfies PluginDefinition)
