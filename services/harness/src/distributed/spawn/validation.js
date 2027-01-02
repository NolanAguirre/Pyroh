const { realpathSync } = require('node:fs')
const { TextDecoder, isDeepStrictEqual } = require('node:util')
const config = require('../../config')
const { listProviders } = require('../../agents/driver')
const { readCatalog } = require('../../agents/modelCatalog')
const { supportsEffort } = require('../../store/modelSettings')
const { loadWorkspace } = require('../../store/workspaceStore')
const { getUiSettings } = require('../../store/uiSettings')
const { PROTOCOL, canonicalJson, validateContract, contractError } = require('../contracts')
const { load } = require('../flag')

const requireField = (ok, code = 'invalid_contract') => {
  if (!ok) throw contractError('Remote spawn refused', code)
}

const validateSpawn = (command, key, peerId) => {
  validateContract('command', command)
  requireField(command.type === 'spawn' && isDeepStrictEqual(command.protocol, PROTOCOL) &&
    command.native === null && command.syncBoundary === null)
  requireField(command.issuer.peerId === key.issuerPeerId && key.issuerPeerId !== peerId, 'untrusted_peer')
  requireField(command.target.peerId === peerId && command.owner.peerId === peerId, 'wrong_owner')
  requireField(key.commandId === command.id && key.sessionId === command.target.sessionId &&
    command.payload.runId !== key.sessionId && isDeepStrictEqual(command.ancestry.parent, command.issuer),
  'id_conflict')
  const { input, execution } = command.payload
  requireField(input?.visibility === 'private' && input.sourcePeerId === key.issuerPeerId, 'content_invalid')
  requireField(execution.kind === 'turn' && ['run', 'plan'].includes(execution.mode))
}

const readSettings = async command => {
  const bytes = await load('spawn').readInput(command)
  let input
  try {
    input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw contractError('Invalid spawn input', 'content_invalid')
  }
  requireField(input && typeof input === 'object' && !Array.isArray(input), 'content_invalid')
  const { task, provider, model, mode, depth, explorationEffort } = input
  requireField(typeof task === 'string' && task.trim() && !task.includes('\0') &&
    typeof provider === 'string' && provider.trim() && typeof mode === 'string' && mode.trim() &&
    (model === null || typeof model === 'string' && model.trim() && model === model.trim() &&
      !model.includes('\0') && model !== 'inherit') &&
    Number.isSafeInteger(depth) && depth >= command.ancestry.depth && depth > 0, 'content_invalid')
  // The issuer writes canonical JSON. Also reject extra and duplicate fields.
  const fields = { task, provider, model, mode, depth }
  if (input.fileWatcherAccess !== undefined) {
    requireField(['none', 'read', 'write'].includes(input.fileWatcherAccess) &&
      (input.fileWatcherAccess !== 'write' || mode === 'agent'), 'content_invalid')
    fields.fileWatcherAccess = input.fileWatcherAccess
  }
  if (explorationEffort !== undefined) {
    requireField(typeof explorationEffort === 'string' && explorationEffort.trim() &&
      ['codex', 'claude', 'grok'].includes(provider) && model !== null, 'content_invalid')
    fields.explorationEffort = explorationEffort
  }
  requireField(bytes.equals(Buffer.from(canonicalJson(fields))), 'content_invalid')
  requireField(command.payload.execution.mode === (mode === 'plan' ? 'plan' : 'run'))
  return input
}

const checkLocal = (input, { localWorkspaceId, allowedRoot }) => {
  const { provider, model, mode, depth } = input
  const workspace = loadWorkspace(localWorkspaceId, config.writeDir)
  requireField(workspace?.id === localWorkspaceId && require('../../harness/delegation').eligibleWorkspace(workspace) &&
    realpathSync(workspace.cwd) === allowedRoot, 'workspace_denied')
  requireField(depth <= getUiSettings(config.writeDir).maxSubagentDepth, 'workspace_denied')
  requireField(listProviders().includes(provider), 'missing_capability')
  if (input.explorationEffort || (model !== null && model !== 'default')) {
    const selected = readCatalog()[provider]?.find(item => item.id === model)
    requireField(selected && (!input.explorationEffort || supportsEffort(selected, input.explorationEffort)), 'missing_capability')
  }
  // Plugin names alone do not pin the issuer's plugin version or permission floor.
  requireField(['agent', 'plan', 'ask'].includes(mode) &&
    (mode === 'agent' || !['grok', 'google'].includes(provider)), 'missing_capability')
  let entry
  try {
    entry = require('../../harness/Harness').childTurnMode(workspace, mode, provider)
  } catch {
    throw contractError('Child mode unavailable', 'missing_capability')
  }
  requireField(entry.id === mode && entry.base === mode, 'missing_capability')
}

module.exports = { validateSpawn, readSettings, checkLocal }
