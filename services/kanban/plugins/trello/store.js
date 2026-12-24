const { pairByName, listOverrides } = require('./pairing')

const createStore = (pool, { signal, log }) => {
  const transaction = async operation => {
    signal.throwIfAborted()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SELECT pg_catalog.pg_advisory_xact_lock(628193, 1)')
      signal.throwIfAborted()
      const result = await operation(client)
      signal.throwIfAborted()
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }

  const pair = (key, read, create) => transaction(async client => {
    const state = await client.query(`
      SELECT value FROM kanban_integration.state WHERE plugin_id = 'trello' AND key = $1
    `, [key])
    const previous = state.rows[0]?.value
    const options = await read(client, previous)
    const { pairs, saved } = await pairByName({
      ...options, warn: (...args) => log.warn(...args),
      create: async title => (await create(client, title)).rows[0].id
    })
    await client.query(`
      INSERT INTO kanban_integration.state AS current_state (plugin_id, key, value)
      VALUES ('trello', $1, $2::JSONB)
      ON CONFLICT (plugin_id, key) DO UPDATE SET value = EXCLUDED.value
      WHERE current_state.value IS DISTINCT FROM EXCLUDED.value
    `, [key, JSON.stringify(saved)])
    return pairs
  })

  // The original adapter only stored card links. Recover unambiguous board
  // and list identities using their checkpointed placement, never a pending move.
  const legacy = async (client, boardId, localId) => {
    const result = await client.query(`
      SELECT DISTINCT col.board_id, col.id AS column_id, link.value ->> 'idBoard' AS board,
        link.value ->> 'idList' AS list
      FROM kanban_integration.mapping AS link
      JOIN kanban.board_column AS col ON col.id = (link.value ->> 'columnId')::UUID
      WHERE link.plugin_id = 'trello' AND link.entity_type = 'card'
        AND link.value ? 'cardId'
        AND ($1::TEXT IS NULL OR (link.value ->> 'idBoard' = $1 AND col.board_id = $2))
    `, [boardId, localId])
    const ids = new Map()
    for (const row of result.rows) {
      const remote = boardId ? row.list : row.board
      const local = boardId ? row.column_id : row.board_id
      if (remote) ids.set(remote, ids.has(remote) && ids.get(remote) !== local ? null : local)
    }
    const pairs = [...ids].map(([remoteId, localId]) => ({ remoteId, localId }))
    return pairs.filter(pair => pair.localId && pairs.every(other => other === pair || other.localId !== pair.localId))
  }

  const boards = ({ boards: remote, overrides }) => pair('boards', async (client, previous) => {
    const local = (await client.query('SELECT id, title FROM kanban.board')).rows
    const saved = previous ?? await legacy(client)
    const resolved = overrides.map(override => {
      if (remote.some(board => board.id === override.remoteId)) return override
      const prior = saved.find(pair => pair.boardId === override.boardId)
      return prior ? { ...override, remoteId: prior.remoteId } : override
    })
    return { local, remote, saved, overrides: resolved }
  }, (client, title) => client.query('INSERT INTO kanban.board (title) VALUES ($1) RETURNING id', [title]))

  const columns = ({ localId, remoteId }, remote, listMap) => pair(`lists:${remoteId}:${localId}`, async (client, previous) => {
    const local = (await client.query('SELECT id, title FROM kanban.board_column WHERE board_id = $1', [localId])).rows
    const saved = previous ?? await legacy(client, remoteId, localId)
    return { local, remote, saved, overrides: listOverrides(local, remote, listMap, saved) }
  }, (client, title) => client.query(`
    INSERT INTO kanban.board_column (board_id, title) VALUES ($1, $2) RETURNING id
  `, [localId, title]))

  const links = async () => {
    const result = await pool.query(`
      SELECT entity_id, value FROM kanban_integration.mapping
      WHERE plugin_id = 'trello' AND entity_type = 'card'
    `)
    return new Map(result.rows.map(row => [row.entity_id, row.value]))
  }

  // Read clocks and values in one snapshot. A reorder, parent change or
  // delayed journal delivery must not make a stale title or move win.
  const tasks = async columnIds => {
    const result = await pool.query(`
      WITH changes AS (
        SELECT entity_id,
          MAX(captured_at) FILTER (WHERE changed_fields ? 'title') AS title_at,
          MAX(captured_at) FILTER (WHERE changed_fields ? 'description') AS description_at,
          MAX(captured_at) FILTER (WHERE changed_fields ? 'column_id') AS column_at
        FROM kanban_integration.event
        WHERE entity_type = 'card' AND operation IN ('insert', 'update')
          AND changed_fields ?| ARRAY['title', 'description', 'column_id']
        GROUP BY entity_id
      )
      SELECT card.id, card.column_id, card.title, card.description, card.parent_id,
        COALESCE(changes.title_at, card.created_at) AS title_at,
        COALESCE(changes.description_at, card.created_at) AS description_at,
        COALESCE(changes.column_at, card.created_at) AS column_at
      FROM kanban.card AS card LEFT JOIN changes ON changes.entity_id = card.id
      WHERE card.column_id = ANY($1::UUID[]) AND NOT card.epic AND card.archived_at IS NULL
      ORDER BY card.column_id, card.position, card.id
    `, [columnIds])
    return new Map(result.rows.map(row => [row.id, row]))
  }

  const unchanged = async (task, client = pool) => {
    const result = await client.query(`
      SELECT id FROM kanban.card
      WHERE id = $1 AND column_id = $2 AND title::TEXT = $3 AND description::TEXT = $4
        AND parent_id IS NOT DISTINCT FROM $5::UUID AND archived_at IS NULL AND NOT epic
    `, [task.id, task.column_id, task.title, task.description, task.parent_id])
    return result.rowCount === 1
  }

  const checkpoint = async (client, id, value) => {
    if (value.cardId) {
      const reverse = await client.query(`
        INSERT INTO kanban_integration.state AS previous (plugin_id, key, value)
        VALUES ('trello', $1, $2::JSONB)
        ON CONFLICT (plugin_id, key) DO UPDATE SET value = EXCLUDED.value
        WHERE previous.value ->> 'id' = EXCLUDED.value ->> 'id'
      `, [`card:${value.cardId}`, { id }])
      if (!reverse.rowCount) throw new Error('Trello card already linked')
    }
    await client.query(`
      INSERT INTO kanban_integration.mapping (plugin_id, entity_type, entity_id, value)
      VALUES ('trello', 'card', $1, $2::JSONB)
      ON CONFLICT (plugin_id, entity_type, entity_id) DO UPDATE SET value = EXCLUDED.value
    `, [id, value])
  }

  const record = (id, value) => transaction(client => checkpoint(client, id, value))

  const isEpic = async (id, client = pool) => {
    const result = await client.query(`
      SELECT id FROM kanban.card WHERE id = $1 AND epic AND parent_id IS NULL AND archived_at IS NULL
    `, [id])
    return result.rowCount === 1
  }

  const save = (task, fields, next, previous, sent) => transaction(async client => {
    if (task && !await unchanged(task, client)) {
      // A local edit raced the HTTP request. Acknowledge only confirmed exports.
      if (sent) await checkpoint(client, task.id, sent)
      return
    }

    let parentId = task?.parent_id ?? null
    if (next.marker && next.marker !== previous?.marker) {
      if (await isEpic(next.marker, client)) parentId = next.marker
    } else if (!next.marker && previous?.marker === parentId) {
      parentId = null
    }

    let id = task?.id
    if (!task) {
      const inserted = await client.query(`
        INSERT INTO kanban.card (column_id, parent_id, author_id, title, description)
        SELECT $1, $2, author.id, $3, $4 FROM kanban.sign_in('Trello') AS author
        RETURNING id
      `, [next.columnId, parentId, fields.title, fields.description])
      id = inserted.rows[0].id
    } else if (task.column_id !== next.columnId || task.parent_id !== parentId ||
      task.title !== fields.title || task.description !== fields.description) {
      await client.query('SELECT kanban.save_card_with_parent($1, $2, $3, $4, $5, FALSE)',
        [id, fields.title, fields.description, next.columnId, parentId])
    }
    await checkpoint(client, id, next)
  })

  return { boards, columns, tasks, links, unchanged, record, isEpic, save }
}

module.exports = { createStore }
