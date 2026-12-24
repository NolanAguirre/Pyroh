const { createHash } = require('node:crypto')

const digest = text => createHash('sha256').update(text).digest('hex')
const cardKey = id => `card:${id}`

const cardFields = card => {
  const name = card.name.trim()
  const description = card.desc || ''
  if (!name) throw new Error('Missing Trello card name')
  const chars = Array.from(name)
  const title = chars.length > 200 ? chars.slice(0, 199).join('') + '…' : name
  const body = title === name ? description : `${name}\n\n${description}`
  return { title, description: Array.from(body).slice(0, 20000).join('') }
}

const createStore = (pool, signal) => {
  const linksFor = async ids => {
    const result = await pool.query(`
      SELECT mapping.entity_id, mapping.value, card.column_id, card.archived_at
      FROM kanban_integration.state AS reverse_link
      JOIN kanban_integration.mapping AS mapping
        ON mapping.plugin_id = reverse_link.plugin_id AND mapping.entity_type = 'card'
        AND mapping.entity_id = (reverse_link.value ->> 'id')::UUID
      LEFT JOIN kanban.card AS card ON card.id = mapping.entity_id
      WHERE reverse_link.plugin_id = 'trello' AND reverse_link.key = ANY($1::public.citext[])
    `, [ids.map(cardKey)])
    return new Map(result.rows.map(row => [row.value.cardId, row]))
  }

  const save = async (remote, columnId, marker, link) => {
    const fields = cardFields(remote)
    const previous = link?.value
    const next = {
      cardId: remote.id, columnId, idBoard: remote.idBoard, idList: remote.idList,
      titleHash: digest(fields.title), descriptionHash: digest(fields.description),
      activity: remote.dateLastActivity, comments: remote.badges?.comments, marker
    }
    if (previous && Object.entries(next).every(([key, value]) => previous[key] === value)) return

    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // Acquire the Kanban ordering lock before reading the card or its prospective parent.
      await client.query('SELECT pg_catalog.pg_advisory_xact_lock(628193, 1)')
      signal.throwIfAborted()
      let id = link?.entity_id
      let current
      if (id) {
        const result = await client.query(`
          SELECT title, description, parent_id, column_id, epic, archived_at
          FROM kanban.card WHERE id = $1 FOR UPDATE
        `, [id])
        current = result.rows[0]
        // A local move since the last checkpoint takes precedence over a stale poll.
        if (!current || current.archived_at || current.epic || current.column_id !== previous.columnId) {
          await client.query('ROLLBACK')
          return
        }
        if (previous.titleHash === next.titleHash) fields.title = current.title
        if (previous.descriptionHash === next.descriptionHash) fields.description = current.description
      }

      let parentId = current?.parent_id ?? null
      if (marker && marker !== previous?.marker) {
        const epic = await client.query(`
          SELECT id FROM kanban.card WHERE id = $1 AND epic AND parent_id IS NULL AND archived_at IS NULL
        `, [marker])
        if (epic.rowCount) parentId = marker
      } else if (!marker && previous?.marker === parentId) {
        parentId = null
      }

      if (!current) {
        const inserted = await client.query(`
          INSERT INTO kanban.card (column_id, parent_id, author_id, title, description)
          SELECT $1, $2, author.id, $3, $4 FROM kanban.sign_in('Trello') AS author
          RETURNING id
        `, [columnId, parentId, fields.title, fields.description])
        id = inserted.rows[0].id
        // A conflicting reservation rolls the whole import back, including the insert.
        await client.query(`
          INSERT INTO kanban_integration.state (plugin_id, key, value) VALUES ('trello', $1, $2::JSONB)
        `, [cardKey(remote.id), { id }])
      } else if (current.column_id !== columnId || current.parent_id !== parentId ||
        current.title !== fields.title || current.description !== fields.description) {
        await client.query('SELECT kanban.save_card_with_parent($1, $2, $3, $4, $5, FALSE)',
          [id, fields.title, fields.description, columnId, parentId])
      }
      await client.query(`
        INSERT INTO kanban_integration.mapping (plugin_id, entity_type, entity_id, value)
        VALUES ('trello', 'card', $1, $2::JSONB)
        ON CONFLICT (plugin_id, entity_type, entity_id) DO UPDATE SET value = EXCLUDED.value
      `, [id, next])
      signal.throwIfAborted()
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }

  return { linksFor, save }
}

module.exports = { createStore }
