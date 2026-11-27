import { failure } from './errors.js'

export const createSettings = (pool, workspaces) => {
  const read = async accountId => {
    const result = await pool.query(`
      SELECT workspace.id AS default_workspace_id
      FROM chatgpt.account_settings AS settings
      LEFT JOIN chatgpt.workspaces AS workspace
        ON workspace.id = settings.default_workspace_id
        AND workspace.account_id = settings.account_id AND NOT workspace.deleted
      WHERE settings.account_id = $1 AND NOT settings.deleted
    `, [accountId])
    return { default_workspace_id: result.rows[0]?.default_workspace_id || null }
  }

  const update = async (accountId, workspaceId) => {
    if (workspaceId !== null && (typeof workspaceId !== 'string' || !workspaceId)) throw failure(400, 'Choose a workspace or Default')
    const resolved = await workspaces.resolve(accountId, workspaceId)
    await pool.query(`
      INSERT INTO chatgpt.account_settings (account_id, default_workspace_id)
      VALUES ($1, $2)
      ON CONFLICT (account_id) DO UPDATE
      SET default_workspace_id = EXCLUDED.default_workspace_id, updated_at = NOW(), deleted = FALSE
    `, [accountId, resolved])
    return read(accountId)
  }

  return { read, update }
}
