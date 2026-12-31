// Provider versions only supply language. All providers use the same prompt
// ids and triggers; omitted versions inherit the current shared text.
const noNativeSpawning = (shared) => `${shared}\nNative spawning cannot be fully blocked by this provider. Do not use native spawning.`
const withDelegationSchemas = (shared, { delegationTools = [] } = {}) => !delegationTools.length ? shared : `${shared}\n\nThe harness_agents MCP tools accept the following JSON argument schemas. Call these tools using their registered MCP names.\n${JSON.stringify(delegationTools.filter(tool => ['terminal_prepare', 'workspace_list', 'image_list', 'spawn', 'status', 'wait', 'stop', 'council_ask'].includes(tool.name)).map(({ name, inputSchema }) => ({ name, inputSchema })), null, 2)}`

const googleDelegation = (shared) => `${noNativeSpawning(shared)}
When a single task spans several parts of the codebase, split exploration into independent questions, even if they all concern the same feature. Launch multiple subagents in parallel in one spawn call using model {{explorationModel}} with provider {{explorationProvider}} when available. Give each a distinct question and a narrow search scope. For example, one can trace the UI caller, another the API handler, and another the storage layer. Combine their findings yourself. Keep small or tightly dependent lookups together.`

const PROVIDER_VERSIONS = {
  codex: {
    ask: (shared) => `${shared}\nCodex uses commandExecution for file reads such as rg and cat. You may use command execution only to inspect files and gather information needed to answer. Do not edit, create, or delete files; run builds, tests, installs, migrations, or services; or execute commands or tools that change local or external state. Command availability is not permission to make changes.`,
  },
  cursor: {
    delegationParent: withDelegationSchemas,
    delegationGrokSubagent: withDelegationSchemas,
    delegationLeader: withDelegationSchemas,
  },
  google: {
    delegationParent: googleDelegation,
    delegationChild: noNativeSpawning,
    delegationLeader: googleDelegation,
  },
  grok: {
    delegationParent: noNativeSpawning,
    delegationGrokSubagent: noNativeSpawning,
    delegationChild: noNativeSpawning,
  },
}

module.exports = { PROVIDER_VERSIONS }
