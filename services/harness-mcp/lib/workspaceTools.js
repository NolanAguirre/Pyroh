const workspaceCreate = {
  name: 'workspace_create',
  description: 'Create a Harness workspace with an explicit name and cwd under the home directory. Set createDirectory only when directory provisioning is authorized. Existing directories and files are never overwritten. Use one stable retryKey for this operation and reuse it with identical arguments after errors or lost responses, including on later turns in the same source workspace.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 200 },
      cwd: { type: 'string', minLength: 1, maxLength: 4096, description: 'Explicit directory path. Relative paths resolve against the configured Harness work base.' },
      createDirectory: { type: 'boolean', default: false, description: 'Create missing directories without overwriting existing entries.' },
      retryKey: { type: 'string', minLength: 1, maxLength: 200 },
    },
    required: ['name', 'cwd', 'retryKey'],
    additionalProperties: false,
  },
}

module.exports = { tools: [workspaceCreate] }
