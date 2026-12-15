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

export const toolResultMetadata = result => {
  const { content, report, results, ...metadata } = result
  return { ...metadata, ...(Array.isArray(results) ? { results: results.map(toolResultMetadata) } : {}) }
}
