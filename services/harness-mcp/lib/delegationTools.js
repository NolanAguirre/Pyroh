// MCP definitions also supply provider prompt schemas through discovery.
const childProperties = { sessionId: { type: 'string', minLength: 1 }, runId: { type: 'string', minLength: 1 } }
const childSchema = { type: 'object', properties: childProperties, required: ['sessionId', 'runId'], additionalProperties: false }
const tools = [
  { name: 'image_list', description: 'List reusable image IDs, filenames, MIME types and sizes from this chat, including images received from another agent and images read through Vision. Pass next as offset until next is null. Use the IDs in spawn agents[].imageIds. No image bytes are returned.', inputSchema: {
    type: 'object', properties: {
      limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
      offset: { type: 'integer', minimum: 0, default: 0 },
    }, additionalProperties: false,
  }, outputSchema: {
    type: 'object', properties: {
      items: { type: 'array', items: {
        type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, mimeType: { type: 'string' }, size: { type: 'integer' } },
        required: ['id', 'name', 'mimeType', 'size'], additionalProperties: false,
      } },
      next: { type: ['integer', 'null'], minimum: 0 },
    }, required: ['items', 'next'], additionalProperties: false,
  } },
  { name: 'terminal_prepare', description: 'Use for commands requiring sudo so the user can enter their password and run the command themselves, or when the user explicitly asks for a terminal card. Use normal execution tools for other authorized commands. Prepare a live terminal card for the user to review, edit, and run once. Does not execute the command. Use a stable retryKey for retries. Workspace and session come from this authenticated MCP connection. Terminal keystrokes and output stay outside the conversation.', inputSchema: {
    type: 'object', properties: {
      command: { type: 'string', minLength: 1, maxLength: 65536 },
      cwd: { type: 'string', description: 'Optional directory relative to the workspace root.' },
      name: { type: 'string', minLength: 1, maxLength: 100 },
      retryKey: { type: 'string', minLength: 1, maxLength: 256, description: 'Stable key for this preparation. Reuse only for the same request.' },
    }, required: ['command', 'retryKey'], additionalProperties: false,
  } },
  { name: 'workspace_list', description: 'List existing local Harness workspaces for attached children, independent chats and epic tickets. Returns items with id, name and cwd. Pass the numeric next value as offset until next is null. The default limit is 50 and the maximum is 100.', inputSchema: {
    type: 'object', properties: {
      limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
      offset: { type: 'integer', minimum: 0, default: 0 },
    }, additionalProperties: false,
  }, outputSchema: {
    type: 'object', properties: {
      items: { type: 'array', items: {
        type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, cwd: { type: 'string' } },
        required: ['id', 'name', 'cwd'], additionalProperties: false,
      } },
      next: { type: ['integer', 'null'], minimum: 0 },
    }, required: ['items', 'next'], additionalProperties: false,
  } },
  { name: 'spawn', description: 'Start a batch of agents, each with a bounded task, context, scope, expected output, and stopping point. Supply an agents array even for one agent. When the user asks to create a new top-level agent, set topLevel to true and omit returnMode. Each attached child or independent chat may use a different workspaceId from workspace_list. Omit workspaceId to stay in the current workspace. For attached children, omit topLevel and choose returnMode for the whole batch. Children report to their parent across workspaces. Results (default) returns child results, completion resumes with one short notice without child responses, and silent never resumes. Delivery waits until every member is terminal, including failed, cancelled, and dontReturn members. Other batches do not delay it. Assign separate files for parallel edits. Provider is chosen from the model unless given. Mode defaults to the caller’s base mode. At most four active agents per caller. The harness enforces depth limits. Retry with the complete batch and all arguments unchanged. Returns batchId, returnMode, and agents in request order. Continue independent work or end your turn. Results and completion modes resume you automatically.', inputSchema: {
    type: 'object', properties: {
      topLevel: { type: 'boolean', description: 'Set true only when the user asks to create a new top-level agent. Starts each agent as an independent chat in its selected workspace. Omit returnMode or use silent. Returns launch links only, with no parent reporting, status, wait or stop.' },
      returnMode: { type: 'string', enum: ['results', 'completion', 'silent'], description: 'Child batch delivery mode, default results. completion sends one concise notice after all members finish, including minimal failure/cancel status, without child responses. silent suppresses automatic delivery. Completion and silent modes override per-agent dontReturn. Ordinary children remain linked in all modes.' },
      agents: { type: 'array', minItems: 1, maxItems: 4, items: {
    type: 'object', properties: { task: { type: 'string', minLength: 1 }, retryKey: { type: 'string', minLength: 1, maxLength: 256, description: 'Stable task key, unique within this batch. Reuse only when retrying the same complete batch.' },
      workspaceId: { type: 'string', minLength: 1, description: 'Execution workspace for this child or independent chat. Use an id from workspace_list or omit for the current workspace.' },
      target: { type: 'string', minLength: 1, maxLength: 100, description: 'Configured remote target alias for an attached text-only child. Omit workspaceId when using a target.' },
      imageIds: { type: 'array', minItems: 1, maxItems: 5, uniqueItems: true,
        items: { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' },
        description: 'Attach selected images in order to this same-workspace agent. Use chat image IDs from the prompt, image_list or a Vision read_attachment image result. Reuse IDs across agents. Omit to send no images.' },
      diagrams: { type: 'boolean', description: 'Set true to connect the Diagrams MCP even without a diagram keyword in the task. Workspace and mode permissions apply. False or omitted keeps automatic selection.' },
      dontReturn: { type: 'boolean', description: 'Legacy per-agent suppression, default false. In results mode, true omits this child output; all members still count toward batch completion. Ignored in completion and silent modes. Prefer batch returnMode for delivery choice; status/wait remain available.' },
      model: { type: 'string', description: 'Default inherit preserves parent provider, model, and settings. For exploration and fact-finding, use the model and provider in your delegation instructions. Use inherit for judgment and implementation, including read-only review. Omit when provider is given to use that provider default.' },
      provider: { type: 'string', enum: ['claude', 'codex', 'cursor', 'grok'], description: 'Optional. Without model, uses the provider default model. claude or codex defaults are also suitable for judgment and implementation, for example when inherit fails.' },
      mode: { type: 'string', pattern: '^(?!(?:constructor|prototype)$)[a-z0-9][a-z0-9-]*$', description: 'Use agent, plan, ask, or an ordinary plugin turn ID authorized in the selected workspace for the chosen provider. The base mode must be at least as restrictive as the caller’s. Launch, workflow and runtime modes are unsupported.' } },
    required: ['task', 'retryKey'], additionalProperties: false,
    } } }, required: ['agents'], additionalProperties: false,
  } },
  { name: 'status', description: 'Read child state, pending user questions, and errors, including earlier turns. Do not poll; batch returnMode controls automatic results, a completion notice, or silence. status/wait can read results in every mode.', inputSchema: childSchema },
  { name: 'wait', description: 'Read the current child result immediately. Does not wait. Do not poll; continue independent work or end your turn while the child runs.', inputSchema: {
    ...childSchema, properties: { ...childProperties, seconds: { type: 'number', minimum: 0, maximum: 20, description: 'Compatibility argument only; does not delay the response.' } },
  } },
  { name: 'stop', description: 'Cancel a child owned by this session, including one started in an earlier turn.', inputSchema: childSchema },
]

module.exports = { tools }
