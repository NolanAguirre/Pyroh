const schemas = require('../../harness/src/harness/fileWatcherSchemas')

const locality = 'Uses this session’s workspace and machine. For a remote workspace use spawn with agents[].target set to the configured alias, omit workspaceId and ask that child to use these tools there.'
const pages = 'Pass next as offset until next is null, even after an empty page.'
const descriptions = {
  file_watcher_list: 'List watches in this workspace. Optionally filter configuration fields with grep. ' + pages,
  file_watcher_get: 'Read a watch configuration and its latest execution status by ID.',
  file_watcher_create: 'Register a persistent command to run on file changes. Enabled by default with a 500 ms debounce. Requires unrestricted writable agent mode.',
  file_watcher_update: 'Change one or more watch settings by ID. Omitted fields are preserved. Requires unrestricted writable agent mode.',
  file_watcher_delete: 'Remove a watch by ID without deleting its watched file. Requires unrestricted writable agent mode.',
  file_watcher_grep: 'Search the registered regular file by watch ID. Returns matching line numbers and text. ' + pages,
}

const tools = Object.entries(descriptions).map(([name, description]) => ({
  name, description: description + ' ' + locality, inputSchema: schemas[name],
}))

module.exports = { tools }
