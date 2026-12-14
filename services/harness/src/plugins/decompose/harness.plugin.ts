import { definePlugin, type PluginDefinition } from 'harness/sdk'

const { pipeline } = require('./steps')
const { createWorkflow } = require('./workflow')
const prompts = require('./prompts')

export default definePlugin({
  manifest: { id: 'decompose', version: '1.1.0', sdkVersion: 1 },
  prompts,
  modelSettings: [{
    id: 'count',
    label: 'Count phases',
    group: 'Decompose',
    allowInherit: true,
    mode: 'ask',
    default: { model: 'inherit' },
  }, {
    id: 'plan',
    label: 'Plan phases',
    group: 'Decompose',
    allowInherit: true,
    mode: 'plan',
    default: { model: 'inherit' },
  }, {
    id: 'execute',
    label: 'Execute phases',
    group: 'Decompose',
    allowInherit: true,
    mode: 'agent',
    default: { model: 'inherit' },
  }],
  getModes: () => [{
    id: 'decompose',
    label: 'Decompose',
    hint: 'Recursively decomposes high-level goals into phased steps.',
    base: 'plan',
    steerable: false,
    sendLabel: 'Decompose',
    placeholder: 'Paste a high-level plan to decompose into sub-phases…',
    workflow: createWorkflow(pipeline),
  }],
} satisfies PluginDefinition)
