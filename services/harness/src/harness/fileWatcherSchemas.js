const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const string = { type: 'string', pattern: '^[^\\x00]*$' }
const absolute = { type: 'string', pattern: '^/[^\\x00]*$' }
const id = { type: 'string', pattern: '^[a-zA-Z0-9_-]+$', maxLength: 128 }
const pagination = {
  offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  limit: { type: 'integer', minimum: 1, maximum: 500 },
}
const config = {
  name: string,
  path: { ...absolute, description: 'Absolute path of the watched file in this workspace.' },
  program: { type: 'string', pattern: '^(?:/[^\\x00]+|[^/\\x00]+)$', description: 'Executable name or absolute path. No implicit shell.' },
  args: { type: 'array', maxItems: 1024, items: string, description: 'Literal arguments. {file} expands to the watched path, also available as FILE_WATCHER_PATH.' },
  cwd: { type: 'string', pattern: '^(?:/[^\\x00]*)?$', description: 'Absolute working directory in this workspace. Empty resets to the watched file’s parent.' },
  debounceMs: { type: 'integer', minimum: 0, maximum: 3600000 },
  enabled: { type: 'boolean' },
}

module.exports = {
  file_watcher_list: schema({ ...pagination, grep: { ...string, maxLength: 2048, description: 'Go regular expression on configuration fields.' } }),
  file_watcher_get: schema({ id }, ['id']),
  file_watcher_create: schema(config, ['path', 'program']),
  file_watcher_update: schema({ id, ...config }, ['id']),
  file_watcher_delete: schema({ id }, ['id']),
  file_watcher_grep: schema({ id, q: { ...string, maxLength: 2048, description: 'Go regular expression.' }, ...pagination }, ['id', 'q']),
}
