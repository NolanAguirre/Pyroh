import { failure } from './errors.js'
import { REASONING_EFFORTS } from './conversations.js'
import { defaultEffort, isVeniceEffort } from './modelCatalog.js'

export const createSettings = (pool, workspaces, provider) => {
  const requireDefaultModel = async (account, model, effort) => {
    if (model) return provider.requireModel(account, model, effort)
    if (!isVeniceEffort(effort)) return
    const [first] = await provider.models(account)
    if (!first) throw failure(400, 'Choose a model from the model catalog')
    return provider.requireModel(account, first.id, effort)
  }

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
    else if (typeof defaultModel !== 'string' || defaultModel.length > 200) throw failure(400, 'Choose a model from the model catalog')

    let defaultReasoningEffort = payload?.default_reasoning_effort
    if (defaultReasoningEffort === undefined || defaultReasoningEffort === null || defaultReasoningEffort === '') defaultReasoningEffort = defaultEffort(defaultModel)
    if (typeof defaultReasoningEffort !== 'string' || !REASONING_EFFORTS.includes(defaultReasoningEffort)) throw failure(400, 'Choose a reasoning effort')
    await requireDefaultModel(account, defaultModel, defaultReasoningEffort)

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

  const readWorkspace = async (accountId, workspaceId) => {
    const resolved = await workspaces.resolve(accountId, workspaceId)
    const settings = await read(accountId)
    const result = resolved ? await pool.query(`
      SELECT default_model, default_reasoning_effort
      FROM chatgpt.workspace_settings
      WHERE account_id = $1 AND workspace_id = $2 AND NOT deleted
    `, [accountId, resolved]) : { rows: [] }
    const overrides = {
      default_model: result.rows[0]?.default_model ?? null,
      default_reasoning_effort: result.rows[0]?.default_reasoning_effort ?? null
    }
    return {
      workspace_id: resolved,
      settings,
      workspace_settings: overrides,
      effective_settings: {
        ...settings,
        default_model: overrides.default_model ?? settings.default_model,
        default_reasoning_effort: overrides.default_reasoning_effort ?? settings.default_reasoning_effort
      }
    }
  }

  const updateWorkspace = async (account, payload) => {
    const workspaceId = payload?.workspace_id
    if (typeof workspaceId !== 'string' || !workspaceId) throw failure(400, 'Choose a workspace. Default (no workspace) uses global defaults.')
    const resolved = await workspaces.resolve(account.id, workspaceId)
    const defaultModel = payload.default_model === '' ? null : payload.default_model ?? null
    if (defaultModel !== null) {
      if (typeof defaultModel !== 'string' || defaultModel.length > 200) throw failure(400, 'Choose a model from the model catalog')
    }
    const defaultReasoningEffort = payload.default_reasoning_effort === '' ? null : payload.default_reasoning_effort ?? null
    if (defaultReasoningEffort !== null && (typeof defaultReasoningEffort !== 'string' || !REASONING_EFFORTS.includes(defaultReasoningEffort))) throw failure(400, 'Choose a reasoning effort or inherit global')
    const current = await readWorkspace(account.id, resolved)
    const effectiveModel = payload.default_model === undefined ? current.effective_settings.default_model : defaultModel ?? current.settings.default_model
    const effectiveEffort = payload.default_reasoning_effort === undefined ? current.effective_settings.default_reasoning_effort : defaultReasoningEffort ?? current.settings.default_reasoning_effort
    await requireDefaultModel(account, effectiveModel, effectiveEffort)
    await pool.query(`
      INSERT INTO chatgpt.workspace_settings AS settings (account_id, workspace_id, default_model, default_reasoning_effort)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (account_id, workspace_id) DO UPDATE
      SET default_model = CASE WHEN $5 OR settings.deleted THEN EXCLUDED.default_model ELSE settings.default_model END,
          default_reasoning_effort = CASE WHEN $6 OR settings.deleted THEN EXCLUDED.default_reasoning_effort ELSE settings.default_reasoning_effort END,
          updated_at = NOW(),
          deleted = FALSE
    `, [account.id, resolved, defaultModel, defaultReasoningEffort, payload.default_model !== undefined, payload.default_reasoning_effort !== undefined])
    return readWorkspace(account.id, resolved)
  }

  return { read, update, readWorkspace, updateWorkspace }
}
