const entities = {
  board: { table: 'board', filters: ['id', 'external_id', 'title'] },
  column: { table: 'board_column', filters: ['id', 'board_id', 'title'] },
  card: { table: 'card', filters: ['id', 'column_id', 'parent_id', 'author_id', 'epic', 'archived_at'] },
  comment: { table: 'card_comment', filters: ['id', 'card_id', 'author_id'] },
  reply: { table: 'comment_reply', filters: ['id', 'comment_id', 'author_id'] },
  user: { table: 'users', filters: ['id', 'name'] },
  epic_row: { table: 'epic_row', filters: ['id', 'board_id', 'epic_id'] },
  attachment: { table: 'card_attachment', filters: ['id', 'card_id', 'completed_at'] },
}

const getEntity = (type) => {
  if (!Object.hasOwn(entities, type)) throw new Error(`Unknown integration entity type: ${type}`)
  return entities[type]
}

const createSource = (pool) => {
  const list = async (type, { filter = {}, after = null, limit = 100 } = {}) => {
    const entity = getEntity(type)
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('Source limit must be between 1 and 1000')
    if (!filter || typeof filter !== 'object' || Array.isArray(filter)) throw new Error('Source filter must be an object')
    const values = [type]
    const conditions = Object.entries(filter).map(([key, value]) => {
      if (!entity.filters.includes(key)) throw new Error(`Unsupported ${type} filter: ${key}`)
      values.push(value)
      return `source.${key} IS NOT DISTINCT FROM $${values.length}`
    })
    if (after !== null) {
      values.push(after)
      conditions.push(`source.id > $${values.length}::UUID`)
    }
    values.push(limit + 1)
    const client = await pool.connect()
    try {
      // All ancestry reads on this page see the same committed source snapshot.
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      const result = await client.query(`
      SELECT $1::TEXT AS entity_type, source.id AS entity_id,
        kanban_integration.safe_row($1, TO_JSONB(source)) AS data,
        kanban_integration.row_context($1, kanban_integration.safe_row($1, TO_JSONB(source))) AS context
      FROM kanban.${entity.table} AS source
      ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
      ORDER BY source.id LIMIT $${values.length}
    `, values)
      const nodes = result.rows.slice(0, limit)
      await client.query('COMMIT')
      return { nodes, next: result.rows.length > limit ? nodes[nodes.length - 1].entity_id : null }
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }

  const get = async (type, id) => {
    const { nodes } = await list(type, { filter: { id }, limit: 1 })
    return nodes[0] || null
  }

  return { get, list }
}

module.exports = { createSource, getEntity }
