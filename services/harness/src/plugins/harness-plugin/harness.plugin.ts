import path from 'node:path'
import { definePlugin, type PluginDefinition } from 'harness/sdk'

const sourceDir = path.resolve(__dirname, '../..')
const template = String.raw`Use this guidance for Harness workspace plugins. Skip it when the user means another plugin system.

A Harness plugin extends agent behavior with prompt instructions, modes, model settings or policy hooks. For a workspace-specific request, look for harness.plugin.ts or harness.plugin.js directly in the current workspace root. Extend the existing file or create harness.plugin.ts if neither exists. Keep exactly one entry file. Harness discovers it automatically and provides harness/sdk.

For a phrase-triggered prompt, adapt this example:

import { definePlugin } from 'harness/sdk'

export default definePlugin({
  manifest: { id: 'release-notes', version: '1.0.0', sdkVersion: 1 },
  prompts: {
    templates: {
      releaseNotes: {
        name: 'Release notes',
        messageTypes: ['user'],
        template: 'Group release notes by feature and flag breaking changes.'
      }
    },
    triggers: {
      releaseNotes: { scope: 'message', patterns: [/\brelease\s+notes\b/gi] }
    }
  }
})

Use a unique lowercase hyphenated manifest ID. Match each template key to its trigger key. Use global case-insensitive regular expressions. Scope 'message' prepends instructions on matching user messages including follow-ups and steers. Scope 'first' checks only the first message. Prompt-only plugins need no mode or built-in action registration.

To add a tool to harness_agents, declare agentTools on a mode with createRuntime. Prefix the tool name with the mode ID and an underscore. Set description, inputSchema and operation. The matching runtime operation receives the authenticated sourceSessionId, sourceRunId, args and cancellation signal in its second argument. Use mcpServices when registering a separate HTTP MCP server.

For more detail, the Harness source directory is ${sourceDir}. Relative to that directory, see sdk/types.ts and sdk/validation.ts for the API, plugins/harness-plugin/harness.plugin.ts for prompts, plugins/fork/harness.plugin.ts for getModes and plugins/council/harness.plugin.ts for agentTools. Use getPrompts for dynamic prompts.

Harness loads bundled, machine-wide, then workspace plugins. Later prompt entries override earlier ones with the same ID.
- Bundled plugins live under ${sourceDir}/plugins/<name>/harness.plugin.ts and require registration in BUNDLED_PLUGINS in registry/sources.ts.
- Machine-wide plugins go in <HARNESS_WRITE_DIR>/plugins/<name>/harness.plugin.ts or harness.plugin.js (default base ~/.harness). To limit one to a workspace outside its repository, set either workspaceId (w_ ID from the workspace URL) or workspaceName (exact case-sensitive name) on the top-level plugin. Use the ID for duplicate names.`

export default definePlugin({
  manifest: { id: 'harness-plugin', version: '1.0.0', sdkVersion: 1 },
  prompts: {
    templates: {
      harnessPlugin: {
        name: 'Harness plugin creation',
        messageTypes: ['user'],
        template,
      },
    },
    triggers: {
      harnessPlugin: {
        scope: 'message',
        patterns: [/\bplugins?\b/gi],
      },
    },
  },
} satisfies PluginDefinition)
