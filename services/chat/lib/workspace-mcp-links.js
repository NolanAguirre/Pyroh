import { pool } from './database.js'
import { failure } from './errors.js'

export const getWorkspaceMcpLink = async ({ accountId, workspaceId, provider }) => {
  if (!accountId || !workspaceId || !provider) return null
  const result = await pool.query(`
    SELECT link.link_id, link.token
    FROM chatgpt_private.workspace_mcp_links AS link
    JOIN chatgpt.accounts AS account ON account.id = link.account_id
    JOIN chatgpt.workspaces AS workspace ON workspace.id = link.workspace_id AND workspace.account_id = account.id
    WHERE link.account_id = $1 AND link.workspace_id = $2 AND link.provider::TEXT = $3
      AND NOT link.deleted AND NOT account.deleted AND NOT workspace.deleted
  `, [accountId, workspaceId, provider])
  const link = result.rows[0]
  return link ? { linkId: link.link_id, token: link.token.toString('base64url') } : null
}

// Hold the selection and ownership through the write, including a no-op unlink.
const selectedWorkspace = `
  SELECT workspace.id, workspace.account_id
  FROM chatgpt.workspaces AS workspace
  JOIN chatgpt.accounts AS account ON account.id = workspace.account_id
  JOIN chatgpt.local_sessions AS session ON session.active_account_id = account.id
  WHERE account.id = $1 AND workspace.id = $2 AND session.id = $3
    AND NOT account.deleted AND NOT workspace.deleted AND NOT session.deleted AND session.expires_at > NOW()
  FOR SHARE
`

const requireWorkspace = result => {
  if (!result.rowCount) throw failure(404, 'Workspace not found', 'workspace_not_found')
}

export const putWorkspaceMcpLink = async ({ accountId, workspaceId, sessionId, provider, linkId, token }) => {
  const result = await pool.query(`
    WITH selected_workspace AS (${selectedWorkspace}), registered AS (
      INSERT INTO chatgpt_private.workspace_mcp_links AS link (account_id, workspace_id, provider, link_id, token)
      SELECT account_id, id, $4, $5, $6 FROM selected_workspace
      ON CONFLICT (account_id, workspace_id, provider) DO UPDATE
      SET link_id = EXCLUDED.link_id, token = EXCLUDED.token, updated_at = NOW(), deleted = FALSE
      WHERE link.deleted OR link.link_id <> EXCLUDED.link_id OR link.token <> EXCLUDED.token
    )
    SELECT id FROM selected_workspace
  `, [accountId, workspaceId, sessionId, provider, linkId, token])
  requireWorkspace(result)
}

export const deleteWorkspaceMcpLink = async ({ accountId, workspaceId, sessionId, provider, linkId }) => {
  const result = await pool.query(`
    WITH selected_workspace AS (${selectedWorkspace}), removed AS (
      DELETE FROM chatgpt_private.workspace_mcp_links AS link
      USING selected_workspace AS workspace
      WHERE link.account_id = workspace.account_id AND link.workspace_id = workspace.id
        AND link.provider = $4 AND link.link_id = $5
    )
    SELECT id FROM selected_workspace
  `, [accountId, workspaceId, sessionId, provider, linkId])
  requireWorkspace(result)
}
