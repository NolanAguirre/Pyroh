const { createSource, getEntity } = require('./source')

const encode = (value) => {
  const encoded = JSON.stringify(value)
  if (encoded === undefined) throw new Error('Integration values must be JSON serializable')
  return encoded
}

const createContext = (pool, pluginId, signal, eventId = null) => {
  const mappingGet = async (type, id) => {
    getEntity(type)
    const result = await pool.query(`
      SELECT value FROM kanban_integration.mapping
      WHERE plugin_id = $1 AND entity_type = $2 AND entity_id = $3
    `, [pluginId, type, id])
    return result.rows[0]?.value ?? null
  }

  const stateGet = async (key) => {
    const result = await pool.query('SELECT value FROM kanban_integration.state WHERE plugin_id = $1 AND key = $2', [pluginId, key])
    return result.rows[0]?.value ?? null
  }

  const checkpoint = async ({ mappings = [], state = [] } = {}) => {
    const savedMappings = mappings.map(({ entityType, entityId, value }) => {
      getEntity(entityType)
      return [pluginId, entityType, entityId, encode(value)]
    })
    const savedState = state.map(({ key, value }) => [pluginId, key, encode(value)])
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      for (const values of savedMappings) {
        await client.query(`
          INSERT INTO kanban_integration.mapping(plugin_id, entity_type, entity_id, value)
          VALUES ($1, $2, $3, $4::JSONB)
          ON CONFLICT (plugin_id, entity_type, entity_id) DO UPDATE SET value = EXCLUDED.value
        `, values)
      }
      for (const values of savedState) {
        await client.query(`
          INSERT INTO kanban_integration.state(plugin_id, key, value) VALUES ($1, $2, $3::JSONB)
          ON CONFLICT (plugin_id, key) DO UPDATE SET value = EXCLUDED.value
        `, values)
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }

  const mappingPut = (entityType, entityId, value) => checkpoint({ mappings: [{ entityType, entityId, value }] })
  const statePut = (key, value) => checkpoint({ state: [{ key, value }] })
  const prefix = `[integration:${pluginId}${eventId ? ` event:${eventId}` : ''}]`
  const log = {
    info: (...args) => console.info(prefix, ...args),
    warn: (...args) => console.warn(prefix, ...args),
    error: (...args) => console.error(prefix, ...args),
  }

  return {
    source: createSource(pool), mapping: { get: mappingGet, put: mappingPut },
    state: { get: stateGet, put: statePut }, checkpoint, log, signal, pluginId, eventId,
  }
}

module.exports = createContext
