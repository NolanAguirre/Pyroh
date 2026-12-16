const ENDPOINT = 'https://api.linear.app/graphql'
const TIMEOUT_MS = 30000

const failure = (message, fields = {}) => {
  return Object.assign(new Error(message), fields)
}

const notFound = errors => {
  return errors.length > 0 && errors.every(error => {
    const code = error?.extensions?.code
    return ['NOT_FOUND', 'ENTITY_NOT_FOUND'].includes(code)
      || (code === 'INPUT_ERROR' && /^Entity not found: (Issue|Comment)\.?$/i.test(error.message || ''))
  })
}

const escapeLabel = value => value.replace(/[\r\n]/g, ' ').replace(/[\\`*_{}[\]()<>#!|]/g, '\\$&')

const createClient = ({ authorization, withAuthorization }) => {
  const request = async (query, variables, context, lookup = false) => {
    if (context.signal?.aborted) throw failure('Linear sync aborted')
    const retryAt = await context.state.get('linear:retryAt')
    if (Number(retryAt) > Date.now()) {
      throw failure('Linear rate limit is still active', { retryAfterMs: Number(retryAt) - Date.now() })
    }
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    const signal = context.signal ? AbortSignal.any([context.signal, timeout]) : timeout
    const post = async (header, requestSignal, token) => {
      // Labels may already contain Markdown escapes. Scrub the current
      // revision inside its delivery window, including any reflected text.
      const escaped = token && escapeLabel(token)
      const redact = token && ((key, value) => typeof value === 'string'
        ? value.replaceAll(escaped, '[redacted]').replaceAll(token, '[redacted]')
        : value)
      const response = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { Authorization: header, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables }, redact),
        redirect: 'error',
        signal: requestSignal
      })
      let body
      try {
        body = redact ? JSON.parse(await response.text(), redact) : await response.json()
      } catch {
        requestSignal.throwIfAborted()
        // Still count the HTTP response and honor a non-JSON 429.
      }
      const rateLimited = response.status === 429 || (Array.isArray(body?.errors) &&
        body.errors.some(error => error?.extensions?.code === 'RATELIMITED'))
      const retryAfter = rateLimited ? response.headers.get('retry-after') : null
      return { ok: response.ok, status: response.status, rateLimited, retryAfter, body }
    }
    let response
    try {
      response = withAuthorization ? await withAuthorization(post, signal) : await post(authorization, signal)
    } catch {
      // Neither response bodies nor transport errors are logged: either may contain credentials.
      if (signal.aborted) throw failure('Linear request aborted or timed out')
      throw failure('Linear request failed or returned invalid JSON')
    }
    const { body } = response
    if (response.rateLimited) {
      const header = response.retryAfter
      const seconds = header && /^\d+(\.\d+)?$/.test(header) ? Number(header) * 1000 : NaN
      const date = header ? Date.parse(header) - Date.now() : NaN
      const retryAfterMs = Math.max(1000, Number.isFinite(seconds) ? seconds : Number.isFinite(date) ? date : 60000)
      await context.state.put('linear:retryAt', Date.now() + retryAfterMs)
      // The host retries deliveries. Persist the server deadline instead of blocking its worker.
      throw failure('Linear rate limit reached', { retryAfterMs })
    }
    if (body === undefined) throw failure('Linear request failed or returned invalid JSON')
    const errors = Array.isArray(body?.errors) ? body.errors : []
    if (lookup && [200, 400, 404].includes(response.status) && notFound(errors)) return null
    if (!response.ok) throw failure(`Linear HTTP request failed (${response.status})`)
    if (errors.length) {
      throw failure('Linear GraphQL request failed')
    }
    if (!body?.data) throw failure('Linear response omitted data')
    return body.data
  }

  const lookup = async (type, id, context) => {
    const fields = type === 'issue'
      ? 'id identifier url description archivedAt trashed team { id }'
      : 'id body issue { id } parent { id }'
    const data = await request(`query($id: String!) { ${type}(id: $id) { ${fields} } }`, { id }, context, true)
    if (!data) return null
    // A bare null is not proof of absence (it can indicate inaccessible data).
    if (!data[type]) throw failure('Linear lookup did not establish whether the entity exists')
    return data[type]
  }

  const mutate = async (name, id, input, context) => {
    const create = name.endsWith('Create')
    const update = name.endsWith('Update')
    const issue = name.startsWith('issue')
    const entity = issue ? 'issue' : 'comment'
    const inputType = `${issue ? 'Issue' : 'Comment'}${create ? 'Create' : 'Update'}Input!`
    const declarations = create ? `$input: ${inputType}` : update ? `$id: String!, $input: ${inputType}` : '$id: String!'
    const args = create ? 'input: $input' : update ? 'id: $id, input: $input' : 'id: $id'
    const fields = create || update ? `${entity} { id${issue ? ' identifier url' : ''} }` : name === 'commentDelete' ? 'entityId' : 'entity { id }'
    const data = await request(`mutation(${declarations}) { ${name}(${args}) { success ${fields} } }`, { id, input }, context)
    const payload = data[name]
    if (payload?.success !== true) throw failure(`Linear ${name} did not succeed`)
    const result = create || update ? payload[entity] : name === 'commentDelete' ? { id: payload.entityId } : payload.entity
    if (result?.id !== (create ? input.id : id)) throw failure(`Linear ${name} returned an unexpected entity`, { unexpectedEntity: true })
    return result
  }

  const states = async (teamId, context) => {
    const nodes = []
    const cursors = new Set()
    let after = null
    do {
      const data = await request('query($id: String!, $after: String) { team(id: $id) { id states(first: 100, after: $after) { nodes { id name type position archivedAt } pageInfo { hasNextPage endCursor } } } }', { id: teamId, after }, context)
      if (data.team?.id !== teamId || !Array.isArray(data.team.states?.nodes)) throw failure('Linear returned an invalid team or workflow states')
      nodes.push(...data.team.states.nodes.filter(state => !state.archivedAt))
      const page = data.team.states.pageInfo
      if (!page || typeof page.hasNextPage !== 'boolean') throw failure('Linear workflow pagination is invalid')
      after = page.hasNextPage ? page.endCursor : null
      if (page.hasNextPage && (!after || cursors.has(after))) throw failure('Linear workflow pagination did not advance')
      if (after) cursors.add(after)
    } while (after !== null)
    return nodes
  }

  return { lookup, mutate, states }
}

module.exports = { createClient, escapeLabel }
