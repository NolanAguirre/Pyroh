const { invalid, fields } = require('../registry/mcpValidation')
const { listProviders } = require('../agents/driver')

const schema = (properties, required = []) => ({ properties, required })
const string = { type: 'string' }
const boolean = { type: 'boolean' }
const id = { ...string, pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' }
const nullableId = { ...id, type: ['string', 'null'] }
const title = { ...string, minLength: 1, maxLength: 200 }
const description = { ...string, maxLength: 20000 }
const authorName = { ...string, minLength: 1, maxLength: 100 }
const offset = { type: 'integer', minimum: 0, maximum: 2147483647 }
const limit = { type: 'integer', minimum: 1, maximum: 100 }
const pagination = { limit, offset }
const workspaceIdPattern = /^w_[a-zA-Z0-9_]+$/
const workspaceId = { ...string, pattern: workspaceIdPattern.source }
const archived = { ...string, enum: ['active', 'archived', 'all'] }
const file = { ...string, pattern: '^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,119}\\.txt$' }
const child = { sessionId: { ...string, minLength: 1 }, runId: { ...string, minLength: 1 } }
const childRequired = ['sessionId', 'runId']

// API input constraints are independent of provider tool definitions.
const schemas = {
  authenticate: schema({}),
  workspace_list: schema(pagination),
  terminal_prepare: schema({
    command: { ...string, minLength: 1, maxLength: 65536 }, cwd: string, name: authorName,
    retryKey: { ...string, minLength: 1, maxLength: 256 },
  }, ['command', 'retryKey']),
  spawn: schema({ topLevel: boolean, returnMode: { ...string, enum: ['results', 'completion', 'silent'] },
    agents: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'object', ...schema({
    task: { ...string, minLength: 1 }, retryKey: { ...string, minLength: 1, maxLength: 256 },
    dontReturn: boolean, model: string, provider: { ...string, enum: listProviders() },
    mode: { ...string, enum: ['agent', 'plan', 'ask'] }, workspaceId,
  }, ['task', 'retryKey']), additionalProperties: false } } }, ['agents']),
  status: schema(child, childRequired),
  wait: schema({ ...child, seconds: { type: 'number', minimum: 0, maximum: 20 } }, childRequired),
  stop: schema(child, childRequired),
  notes_list: schema({}),
  notes_read: schema({ file }),
  notes_write: schema({ file, text: string }, ['file', 'text']),
  notes_create: schema({ name: file }),
  notes_search: schema({
    query: { ...string, minLength: 1, maxLength: 200 }, file, caseSensitive: boolean, limit,
    maxFiles: { type: 'integer', minimum: 1, maximum: 200 },
    fileOffset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    lineOffset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  }, ['query']),
  kanban_get_workspace_kanban: schema({ create: boolean }),
  kanban_list_boards: schema(pagination),
  kanban_get_board: schema({ boardId: id }, ['boardId']),
  kanban_create_board: schema({ title }, ['title']),
  kanban_update_board: schema({ boardId: id, title }, ['boardId', 'title']),
  kanban_delete_board: schema({ boardId: id }, ['boardId']),
  kanban_list_columns: schema({ boardId: id, ...pagination }),
  kanban_create_column: schema({ boardId: id, title }, ['title']),
  kanban_update_column: schema({ columnId: id, title }, ['columnId', 'title']),
  kanban_move_column: schema({ columnId: id, beforeColumnId: nullableId }, ['columnId']),
  kanban_delete_column: schema({ columnId: id }, ['columnId']),
  kanban_list_items: schema({
    boardId: id, columnId: id, parentId: nullableId, epic: boolean, archived,
    limit, columnOffset: offset, itemOffset: offset,
  }),
  kanban_get_item: schema({ itemId: id }, ['itemId']),
  kanban_get_epic: schema({ epicId: id, includeTasks: boolean }, ['epicId']),
  kanban_list_item_comments: schema({ itemId: id, ...pagination }, ['itemId']),
  kanban_add_item_comment: schema({
    itemId: id, body: { ...string, minLength: 1, maxLength: 20000, pattern: '\\S' }, authorName, isBlocker: boolean,
  }, ['itemId', 'body']),
  kanban_set_comment_blocker: schema({
    itemId: id, commentId: id, action: { ...string, enum: ['mark', 'unmark', 'resolve', 'reopen'] },
  }, ['itemId', 'commentId', 'action']),
  kanban_list_blockers: schema({ itemId: id, ...pagination }, ['itemId']),
  kanban_search_items: schema({
    query: { ...string, minLength: 1, pattern: '\\S' }, boardId: id,
    fields: { type: 'array', items: { ...string, enum: ['title', 'description', 'comments'] }, minItems: 1, maxItems: 3, uniqueItems: true },
    archived, ...pagination,
  }, ['query']),
  kanban_create_item: schema({
    boardId: id, columnId: id, title, description, parentId: nullableId, epic: boolean, authorName,
  }, ['columnId', 'title']),
  kanban_update_item: schema({
    itemId: id, title, description, columnId: id, parentId: nullableId, epic: boolean,
  }, ['itemId']),
  kanban_move_item: schema({ itemId: id, columnId: id, parentId: nullableId, beforeItemId: nullableId }, ['itemId']),
  kanban_archive_item: schema({ itemId: id }, ['itemId']),
  kanban_restore_item: schema({ itemId: id }, ['itemId']),
  kanban_list_epics: schema({ boardId: id, ...pagination }),
  kanban_move_epic: schema({ boardId: id, epicId: id, beforeEpicId: nullableId }, ['epicId']),
  mcp_list: schema({}),
  mcp_include: schema({ service: title, prompt: { ...string, minLength: 1, maxLength: 16000 } }, ['service', 'prompt']),
}

const validateValue = (property, value, key) => {
  const types = Array.isArray(property.type) ? property.type : [property.type]
  const validType = types.some(type => type === 'null' ? value === null
    : type === 'integer' ? Number.isSafeInteger(value)
      : type === 'number' ? typeof value === 'number' && Number.isFinite(value)
        : type === 'array' ? Array.isArray(value) : typeof value === type)
  if (!validType || (property.enum && !property.enum.includes(value))) throw invalid(`Invalid ${key}`)
  if (typeof value === 'string' && ((property.minLength !== undefined && value.length < property.minLength)
    || (property.maxLength !== undefined && value.length > property.maxLength)
    || (property.pattern && !new RegExp(property.pattern).test(value)))) throw invalid(`Invalid ${key}`)
  if (typeof value === 'number' && ((property.minimum !== undefined && value < property.minimum)
    || (property.maximum !== undefined && value > property.maximum))) throw invalid(`Invalid ${key}`)
  if (Array.isArray(value)) {
    if ((property.minItems !== undefined && value.length < property.minItems)
      || (property.maxItems !== undefined && value.length > property.maxItems)
      || (property.uniqueItems && new Set(value).size !== value.length)) throw invalid(`Invalid ${key}`)
    for (const item of value) validateValue(property.items, item, key)
  }
  if (property.type === 'object') {
    fields(value, Object.keys(property.properties), key)
    for (const name of property.required || []) {
      if (!Object.hasOwn(value, name)) throw invalid(`${key}.${name} is required`)
    }
    for (const [name, item] of Object.entries(value)) validateValue(property.properties[name], item, `${key}.${name}`)
  }
}

const validateOperation = (operation, args) => {
  if (!Object.hasOwn(schemas, operation)) throw invalid('Unknown agent operation')
  const { properties, required } = schemas[operation]
  fields(args, Object.keys(properties), 'argument')
  for (const key of required) {
    if (!Object.hasOwn(args, key)) throw invalid(`${key} is required`)
  }
  for (const [key, value] of Object.entries(args)) validateValue(properties[key], value, key)
  if (operation === 'spawn' && !args.topLevel && args.agents.some(agent => Object.hasOwn(agent, 'workspaceId'))) {
    throw invalid('workspaceId requires topLevel: true')
  }
}

const validateRequest = body => {
  fields(body, ['operation', 'arguments'], 'request')
  if (!Object.hasOwn(body, 'operation') || typeof body.operation !== 'string' || !body.operation) throw invalid('operation is required')
  return { operation: body.operation, arguments: body.operation === 'authenticate' && body.arguments === undefined ? {} : body.arguments }
}

module.exports = { validateOperation, validateRequest, workspaceIdPattern }
