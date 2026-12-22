const crypto = require('crypto')

const canonical = (value) => {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort()
    .filter(key => value[key] !== undefined).map(key => [key, canonical(value[key])]))
  return value
}
const fingerprint = (value) => crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')

// Callbacks cannot be persisted; their presence determines provider tool definitions.
const snapshot = (provider, settings, tools, extras = {}, definitions = {}) => ({
  provider,
  settings,
  tools: { ...tools, askUser: undefined, askUserEnabled: typeof tools.askUser === 'function' },
  delegationDefinitions: tools.mcpServers?.some(server => server.name === 'harness_agents')
    ? fingerprint(definitions.harness_agents || []) : null,
  workspaceDefinitions: tools.mcpServers?.some(server => server.name === 'harness_mcp')
    ? fingerprint(definitions.harness_mcp || []) : null,
  visionDefinitions: tools.mcpServers?.some(server => server.name === 'vision')
    ? fingerprint(definitions.vision || []) : null,
  diagramsDefinitions: tools.mcpServers?.some(server => server.name === 'diagrams')
    ? fingerprint(definitions.diagrams || []) : null,
  ...extras,
})

const compare = (source, current) => ({
  sourceKnown: Boolean(source),
  sourceFingerprint: source ? fingerprint(source) : null,
  fingerprint: fingerprint(current),
  mcpEndpointsChanged: source ? fingerprint(source.tools?.mcpServers || []) !== fingerprint(current.tools?.mcpServers || []) : null,
  toolConfigurationChanged: source ? fingerprint({ ...source.tools, mcpServers: undefined }) !== fingerprint({ ...current.tools, mcpServers: undefined }) : null,
  delegationDefinitionsChanged: source ? source.delegationDefinitions !== current.delegationDefinitions : null,
  workspaceDefinitionsChanged: source ? source.workspaceDefinitions !== current.workspaceDefinitions : null,
  visionDefinitionsChanged: source ? source.visionDefinitions !== current.visionDefinitions : null,
  diagramsDefinitionsChanged: source ? (source.diagramsDefinitions ?? null) !== current.diagramsDefinitions : null,
  // Providers do not expose their serialized cache prefix. Configuration changes
  // are evidence of possible prefix changes, not proof of a cache hit or miss.
  prefixImpact: 'unknown',
})

module.exports = { snapshot, compare, fingerprint }
