const { record } = require('../sdk')
const { aggregateUsage } = require('./aggregateUsage')

const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freeze(item)
    Object.freeze(value)
  }
  return value
}

const invalid = () => { throw new Error('Invalid analytics result') }

const fields = (value, allowed) => {
  const input = record(value, 'report')
  if (Object.keys(input).some(key => !allowed.includes(key))) invalid()
  return input
}

const text = (value, max = 512) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) invalid()
  return value
}

const key = value => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(value)) invalid()
  return value
}

const list = (items = [], project) => {
  if (!Array.isArray(items) || items.length > 5000) invalid()
  return Array.from(items, project)
}

const unique = items => {
  if (new Set(items.map(item => item.key)).size !== items.length) invalid()
  return items
}

const metric = value => {
  const item = fields(value, ['key', 'label', 'value', 'unit'])
  if (!Number.isFinite(item.value)) invalid()
  return { key: key(item.key), label: text(item.label), value: item.value, unit: text(item.unit, 64) }
}

const warning = value => {
  const item = fields(value, ['code', 'message'])
  return { code: key(item.code), ...(item.message !== undefined ? { message: text(item.message, 2048) } : {}) }
}

const nodeFields = [
  'key', 'label', 'outcome', 'detail', 'metrics', 'warnings', 'sources', 'usage', 'reports', 'rows', 'sections',
]

// Only branches and inclusions issued to this invocation can enter its totals.
// Keep the union private and publish individual turn facts at their source.
const buildReport = (draft, group, branches, inclusions) => {
  const references = new Map(group.references.map(ref => [ref.key, ref]))
  let size = 0
  let height = 0
  const section = (value, depth) => {
    if (depth > 12 || ++size > 10000) invalid()
    const node = fields(value, nodeFields)
    const parts = []
    const warnings = list(node.warnings, warning)
    const sources = list(node.sources, id => {
      const ref = references.get(id)
      if (!ref || (ref.target.type !== 'session' && !(ref.kind === 'prior' && ref.target.type === group.type))) invalid()
      return ref
    })
    if (node.usage !== undefined) {
      if (!branches.has(node.usage)) invalid()
      parts.push(node.usage)
      sources.push(...node.usage.turns)
    }
    const children = items => unique(list(items, child => {
      const result = section(child, depth + 1)
      parts.push(result.branch)
      return result.node
    }))
    const sections = children(node.sections)
    const rows = children(node.rows)
    const reports = list(node.reports, inclusion => {
      if (!inclusions.has(inclusion)) invalid()
      const nested = inclusions.get(inclusion)
      if (nested) {
        size += nested.size
        if (size > 10000) invalid()
        height = Math.max(height, nested.height + 1)
        parts.push(nested.branch)
      } else warnings.push(inclusion.warning)
      return inclusion
    })
    const timing = depth === 0 ? { startedAt: group.startedAt, endedAt: group.endedAt } : {}
    if (depth === 0) warnings.push(...group.warnings)
    const branch = aggregateUsage(parts, { ...timing, warnings })
    const { direct, delegated, combined, elapsedMs } = branch
    return {
      branch,
      node: {
        key: key(node.key), label: text(node.label),
        ...(node.outcome !== undefined ? { outcome: text(node.outcome) } : {}),
        ...(node.detail !== undefined ? { detail: text(node.detail, 16384) } : {}),
        metrics: unique(list(node.metrics, metric)),
        usage: { direct, delegated, combined, elapsedMs },
        sources, rows, sections, reports, warnings: branch.warnings, partial: branch.warnings.length > 0,
      },
    }
  }

  const { node, branch } = section(draft, 0)
  const report = freeze({ version: 1, workspaceId: group.workspaceId, mode: group.type, groupId: group.id, ...node })
  return { report, branch, height, size }
}

module.exports = { buildReport, freeze }
