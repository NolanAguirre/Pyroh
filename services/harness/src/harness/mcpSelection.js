const store = require('../store/sessionStore')
const mcp = require('../registry/mcp')

// Session selections contain canonical IDs only. Endpoints and permissions are
// resolved again for each turn, including after a provider conversation reset.
const initialize = (session, writeDir, runs) => {
  const saved = store.loadSession(session.id, writeDir)?.mcpSelection || session.mcpSelection
  if (saved?.version === 1 && Array.isArray(saved.ids)) {
    session.mcpSelection = saved
    return saved
  }
  const evidence = runs || [
    ...(session.fork ? require('./fork').readForkHistory(session.id, writeDir)?.runs || [] : []),
    ...store.listRuns(session.id, writeDir),
  ]
  const ids = new Set(evidence.flatMap(run => run.mcp?.ids || []).filter(id => typeof id === 'string'))
  const configurations = [session.providerConfiguration, session.fork?.sourceConfiguration]
  const names = new Set(configurations.flatMap(configuration => [
    ...(configuration?.tools?.mcpServers || []).map(server => server.name),
    ...(configuration?.tools?.removedMcpServers || []),
  ]))
  if (names.size) {
    const resolved = mcp.resolve(require('../registry/harnessApi').sessionWorkspace(session))
    for (const entry of resolved.services) if (names.has(entry.name)) ids.add(entry.id)
  }
  // Even an empty result marks recovery complete, avoiding another history scan.
  const selection = { version: 1, ids: [...ids] }
  store.updateSession(session.id, { mcpSelection: selection }, writeDir)
  session.mcpSelection = selection
  return selection
}

const retain = (session, ids, writeDir) => {
  const previous = session.mcpSelection
  const retained = [...new Set([...previous.ids, ...ids])]
  if (retained.length === previous.ids.length) return
  const selection = { ...previous, ids: retained }
  store.updateSession(session.id, { mcpSelection: selection }, writeDir)
  session.mcpSelection = selection
}

module.exports = { initialize, retain }
