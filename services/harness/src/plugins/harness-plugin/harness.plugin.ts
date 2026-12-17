import { definePlugin, type PluginDefinition } from 'harness/sdk'

const template = `A Harness plugin is a module that exports a plugin definition through definePlugin from 'harness/sdk'. It can add modes with getModes, provide prompt templates and phrase triggers through prompts or getPrompts, and declare model settings or policy hooks. Harness loads bundled plugins, then machine-wide plugins, then the workspace plugin, with later prompt overlays overriding earlier entries with the same ID.

When creating or changing a Harness plugin:
- Read services/harness/src/sdk/types.ts, services/harness/src/sdk/validation.ts, and the closest existing plugin in services/harness/src/plugins/ for the current API and conventions.
- For a plugin shipped with Harness, create services/harness/src/plugins/<name>/harness.plugin.ts and add <name> to BUNDLED_PLUGINS in services/harness/src/registry/sources.ts.
- For a machine-wide plugin, create <HARNESS_WRITE_DIR>/plugins/<name>/harness.plugin.ts or harness.plugin.js. The default HARNESS_WRITE_DIR is ~/.harness. These directories are discovered automatically.
- To keep a plugin outside the repository and apply it to one workspace, use the same global directory and set either workspaceId or workspaceName on the top-level definePlugin object. Use the local w_ ID from the workspace URL or the exact, case-sensitive workspace name. Duplicate active names require an ID. Omit both fields to apply the global plugin everywhere.
- For a workspace-only plugin, use harness.plugin.ts or harness.plugin.js directly in the workspace root. Extend an existing workspace plugin when present. Keep exactly one of these entry files in each plugin directory.
- Default-export definePlugin({ manifest: { id: '<name>', version: '1.0.0', sdkVersion: 1 }, ... }). Use a unique lowercase, hyphenated ID and follow the SDK types. TypeScript plugins can use satisfies PluginDefinition.
- For phrase-based instructions, add prompts.templates.<id> with name, messageTypes: ['user'], and template. Add prompts.triggers.<id> with the same ID, scope: 'message', and case-insensitive global regular expressions in patterns. This injects the template on matching user messages, including follow-ups and steers. Use scope: 'first' only for first-message matching.
- For selectable behavior, add getModes using an existing mode plugin as the example. A prompt-only plugin needs no mode or built-in prompt action registration.
Apply this guidance to the user's requested work and follow their scope and execution limits.`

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
        patterns: [/\bharness\s+plugins?\b/gi],
      },
    },
  },
} satisfies PluginDefinition)
