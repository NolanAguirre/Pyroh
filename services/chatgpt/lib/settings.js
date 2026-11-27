import { failure } from './errors.js'
import { REASONING_EFFORTS } from './conversations.js'

export const createSettings = (pool, workspaces, provider) => {
  const read = async accountId => {
    const result = await pool.query(`
      SELECT workspace.id AS default_workspace_id,
             settings.default_model,
             settings.default_reasoning_effort
      FROM chatgpt.account_settings AS settings
      LEFT JOIN chatgpt.workspaces AS workspace
        ON workspace.id = settings.default_workspace_id
        AND workspace.account_id = settings.account_id AND NOT workspace.deleted
      WHERE settings.account_id = $1 AND NOT settings.deleted
    `, [accountId])
    const row = result.rows[0]
    return {
      default_workspace_id: row?.default_workspace_id || null,
      default_model: row?.default_model || null,
      default_reasoning_effort: row?.default_reasoning_effort || 'medium'
    }
  }

  const update = async (account, payload) => {
    const workspaceId = payload?.default_workspace_id
    if (workspaceId !== null && workspaceId !== undefined && (typeof workspaceId !== 'string' || !workspaceId)) throw failure(400, 'Choose a workspace or Default')
    const resolved = await workspaces.resolve(account.id, workspaceId === undefined ? null : workspaceId)

    let defaultModel = payload?.default_model
    if (defaultModel === undefined || defaultModel === '' || defaultModel === null) defaultModel = null
    else if (typeof defaultModel !== 'string' || defaultModel.length > 200) throw failure(400, 'Choose a model from the ChatGPT model catalog')
    if (defaultModel !== null) {
      const models = await provider.models(account)
      if (!models.some(value => value.id === defaultModel)) throw failure(400, 'This model is not available for the selected ChatGPT account')
    }

    let defaultReasoningEffort = payload?.default_reasoning_effort
    if (defaultReasoningEffort === undefined || defaultReasoningEffort === null || defaultReasoningEffort === '') defaultReasoningEffort = 'medium'
    if (typeof defaultReasoningEffort !== 'string' || !REASONING_EFFORTS.includes(defaultReasoningEffort)) throw failure(400, 'Choose a reasoning effort')

    await pool.query(`
      INSERT INTO chatgpt.account_settings (account_id, default_workspace_id, default_model, default_reasoning_effort)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (account_id) DO UPDATE
      SET default_workspace_id = EXCLUDED.default_workspace_id,
          default_model = EXCLUDED.default_model,
          default_reasoning_effort = EXCLUDED.default_reasoning_effort,
          updated_at = NOW(),
          deleted = FALSE
    `, [account.id, resolved, defaultModel, defaultReasoningEffort])
    return read(account.id)
  }

  return { read, update }
}
