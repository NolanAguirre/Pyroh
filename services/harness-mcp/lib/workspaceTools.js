const workspaceCreate = {
  name: 'workspace_create',
  description: 'Create a Harness workspace with a name and stable retryKey. Omit cwd to derive a safe directory name under HARNESS_WORKSPACE_PARENT (defaults to home) and create missing directories by default. An explicit cwd remains supported under the home directory and defaults to requiring an existing directory. Explicit createDirectory:false always requires an existing directory. Existing directories are reused and files are never overwritten. Reuse the same retryKey with identical arguments after errors or lost responses, including on later turns in the same source workspace. Retries keep the original directory even if configuration changes.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 200 },
      cwd: { type: 'string', minLength: 1, maxLength: 4096, description: 'Optional directory path. Relative paths resolve against the configured Harness work base. Omit to derive a directory from name under HARNESS_WORKSPACE_PARENT, for example TCG-Explorer becomes tcg-explorer.' },
      createDirectory: { type: 'boolean', description: 'Create missing directories without overwriting existing entries. Defaults to true when cwd is omitted, false when cwd is supplied. Explicit false requires the directory to exist.' },
      retryKey: { type: 'string', minLength: 1, maxLength: 200 },
    },
    required: ['name', 'retryKey'],
    additionalProperties: false,
  },
}

module.exports = { tools: [workspaceCreate] }
