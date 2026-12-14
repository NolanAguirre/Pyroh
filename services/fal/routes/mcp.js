import express from 'express'
import { isObject } from '../lib/fal.js'
import { validateFields } from '../lib/rest.js'

const versions = ['2025-06-18', '2025-03-26', '2024-11-05']
const instructions = 'Discover the exact endpoint ID with search_models. Never invent model IDs or aliases from display names. Follow next_cursor with the same query, category and limit until it is null or has_more is false. Read get_model_schema for the full OpenAPI schema, including required inputs, defaults and references, before generating. For image editing, provide remotely accessible image URLs in the exact URL fields required by that schema, not local paths. generate_image submits a paid fal queue job immediately and does not wait for images. Submit only when the user authorizes generation. Save its model and request_id, then poll get_image_generation with those same values instead of resubmitting. COMPLETED can still be a failed job. Check errors and has_images, and inspect output when no image URLs are recognized. If submission fails without a request ID, do not automatically retry because the job may already have been charged.'

const modelProperty = { type: 'string', minLength: 3, maxLength: 256, description: 'Exact owner/app endpoint ID, including any model subpath, returned by model discovery. Do not guess aliases.' }
const requestIdProperty = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9_-]+$', description: 'The request_id from the original queue submission. Reuse it for every poll.' }
const readAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }
const definitions = [
  {
    name: 'search_models',
    description: 'Discover fal model endpoint IDs by display name, keyword or category before generation. Never guess a model route. Results include metadata, next_cursor and has_more. Continue with cursor=next_cursor and unchanged filters/limit until next_cursor is null or has_more is false. Then use get_model_schema on the selected exact endpoint ID.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 512 },
        category: { type: 'string', minLength: 1, maxLength: 128 },
        cursor: { type: 'string', minLength: 1, maxLength: 4096 },
        limit: { type: 'integer', minimum: 1, maximum: 100 }
      },
      additionalProperties: false
    },
    annotations: readAnnotations
  },
  {
    name: 'get_model_schema',
    description: 'Get metadata and the complete OpenAPI schema for an exact discovered model endpoint. Inspect its request schema, required fields, defaults and references before generate_image. Image editing models generally require remotely accessible image URLs in schema-defined fields, not local file paths. No alias resolution is performed.',
    inputSchema: { type: 'object', properties: { model: modelProperty }, required: ['model'], additionalProperties: false },
    annotations: readAnnotations
  },
  {
    name: 'generate_image',
    description: 'Submit one paid image generation or editing job to the fal queue using an exact discovered model and input matching its full schema. Obtain user authorization for the paid generation first. Image edits need accessible image URLs in the schema-defined fields. Returns promptly with model, request_id and status, not finished images. Save the request_id and poll get_image_generation instead of submitting again. Never automatically retry an uncertain submission, which may already have been charged.',
    inputSchema: {
      type: 'object',
      properties: {
        model: modelProperty,
        input: { type: 'object', additionalProperties: true, description: 'Model-specific input object. Read the full get_model_schema response first, including all referenced schemas.' }
      },
      required: ['model', 'input'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  },
  {
    name: 'get_image_generation',
    description: 'Poll the original model and request_id without creating another paid job. Returns status and available logs, and fetches the result when COMPLETED. COMPLETED can still mean failure: inspect errors. Image URLs are normalized into images and has_images. Unrecognized output is preserved in output and does not imply image success. Keep polling queued or running jobs with the same request_id instead of resubmitting.',
    inputSchema: {
      type: 'object',
      properties: { model: modelProperty, request_id: requestIdProperty },
      required: ['model', 'request_id'],
      additionalProperties: false
    },
    annotations: readAnnotations
  }
]

const createMcp = (client, config) => {
  const rpcError = (response, status, id, code, message) => response.status(status).json({
    jsonrpc: '2.0', id, error: { code, message }
  })

  const prepare = (request, response, next) => {
    response.set('Cache-Control', 'no-store')
    const origin = request.get('origin')
    if (origin !== undefined) {
      let allowed = false
      try {
        const url = new URL(origin)
        allowed = url.origin === origin && ['http:', 'https:'].includes(url.protocol) &&
          ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
          Number(url.port || (url.protocol === 'https:' ? 443 : 80)) === config.port
      } catch {
        allowed = false
      }
      if (!allowed) return rpcError(response, 403, null, -32000, 'Origin is not allowed')
    }
    if (request.method !== 'POST') {
      response.set('Allow', 'POST')
      return rpcError(response, 405, null, -32000, 'Only stateless POST is supported. No SSE stream or session is available.')
    }
    const version = request.get('mcp-protocol-version')
    if (version && !versions.includes(version)) return rpcError(response, 400, null, -32000, 'Unsupported MCP protocol version')
    if (!request.is('application/json')) return rpcError(response, 415, null, -32000, 'Send uncompressed application/json')
    if (!request.accepts('application/json')) return rpcError(response, 406, null, -32000, 'Accept must allow application/json')
    return next()
  }

  const calls = {
    search_models: args => {
      validateFields(args, ['query', 'category', 'cursor', 'limit'])
      return client.searchModels({ q: args.query, category: args.category, cursor: args.cursor, limit: args.limit })
    },
    get_model_schema: args => {
      validateFields(args, ['model'])
      return client.getModelSchema(args.model)
    },
    generate_image: args => {
      validateFields(args, ['model', 'input'])
      return client.generateImage(args.model, args.input)
    },
    get_image_generation: args => {
      validateFields(args, ['model', 'request_id'])
      return client.getImageGeneration(args.model, args.request_id)
    }
  }

  const handle = async (request, response) => {
    const message = request.body
    const hasId = isObject(message) && Object.hasOwn(message, 'id')
    const validId = hasId && (typeof message.id === 'string' || Number.isSafeInteger(message.id))
    const id = validId ? message.id : null
    if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' || !message.method ||
      (hasId && !validId) || (message.params !== undefined && !isObject(message.params)) ||
      Object.keys(message).some(key => !['jsonrpc', 'id', 'method', 'params'].includes(key))) {
      return rpcError(response, 400, id, -32600, 'Invalid JSON-RPC request. Send one object with jsonrpc="2.0", method, optional object params and a string or integer id.')
    }
    // Notifications never execute tools, especially paid submissions.
    if (!hasId) return response.status(202).end()
    const params = message.params || {}
    const result = value => response.json({ jsonrpc: '2.0', id, result: value })
    if (message.method === 'initialize') {
      if (typeof params.protocolVersion !== 'string' || !isObject(params.capabilities) ||
        !isObject(params.clientInfo) || typeof params.clientInfo.name !== 'string' || typeof params.clientInfo.version !== 'string') {
        return rpcError(response, 200, id, -32602, 'initialize requires protocolVersion, capabilities and clientInfo with name and version')
      }
      return result({
        protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'fal', version: '1.0.0' },
        instructions
      })
    }
    if (message.method === 'ping') return result({})
    if (message.method === 'tools/list') {
      if (params.cursor !== undefined) return rpcError(response, 200, id, -32602, 'The four tools fit on one page. Omit cursor. Model search pagination uses search_models arguments.')
      return result({ tools: definitions })
    }
    if (message.method !== 'tools/call') return rpcError(response, 200, id, -32601, 'Method not found')
    if (typeof params.name !== 'string' || !Object.hasOwn(calls, params.name)) return rpcError(response, 200, id, -32602, 'Unknown tool name')
    if (params.arguments !== undefined && !isObject(params.arguments)) return rpcError(response, 200, id, -32602, 'Tool arguments must be an object')
    try {
      const data = await calls[params.name](params.arguments || {})
      return result({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false })
    } catch (error) {
      const data = client.errorPayload(error)
      return result({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: true })
    }
  }

  const parseError = (error, request, response, next) => {
    if (response.headersSent) return next(error)
    if (error.type === 'entity.too.large') return rpcError(response, 413, null, -32000, 'Request body exceeds 2 MiB')
    if (error.status === 415) return rpcError(response, 415, null, -32000, 'Send uncompressed application/json')
    if (error.status === 400) return rpcError(response, 400, null, -32700, 'Parse error: send valid JSON')
    return rpcError(response, 500, null, -32603, 'Internal error')
  }

  return [prepare, express.json({ limit: '2mb', inflate: false, strict: false }), handle, parseError]
}

export default createMcp
