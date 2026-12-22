export const toolArguments = args => ({
  path: typeof args?.path === 'string' ? args.path.slice(0, 1024) : null,
  ...(typeof args?.url === 'string' ? { url: args.url.slice(0, 8192) } : {}),
  ...(typeof args?.query === 'string' ? { query: args.query.slice(0, 1024) } : {}),
  ...(typeof args?.mode === 'string' ? { mode: args.mode.slice(0, 20) } : {}),
  ...(Array.isArray(args?.items) ? { items: args.items.slice(0, 100).map(item => ({
    path: typeof item?.path === 'string' ? item.path.slice(0, 1024) : null,
    ...(typeof item?.query === 'string' ? { query: item.query.slice(0, 1024) } : {}),
    ...(typeof item?.mode === 'string' ? { mode: item.mode.slice(0, 20) } : {})
  })) } : {})
})

export const interruptionMessage = ({ name, mode }) => {
  if (name === 'fetch') return 'The web fetch was interrupted.'
  if (name === 'spawn_subagent') return mode === 'read'
    ? 'The read-only sub-agent was interrupted.'
    : 'The sub-agent was interrupted. Check saved changes before retrying.'
  if (name === 'write_file' || name === 'delete_file') return 'The operation was interrupted. Read the file before retrying a write or deletion.'
  return 'The operation was interrupted.'
}

export const toolResultMetadata = result => {
  if (result.workspaceMcp) return { ok: result.ok, image_count: result.workspaceMcp.images.length }
  const { content, report, results, ...metadata } = result
  return { ...metadata, ...(Array.isArray(results) ? { results: results.map(toolResultMetadata) } : {}) }
}

// Workspace results live only in the active model request. Keep a receipt for replay.
export const toolHistoryOutput = result => JSON.stringify(result.workspaceMcp
  ? { ...toolResultMetadata(result), notice: 'Workspace tool data omitted from history.' }
  : result)
