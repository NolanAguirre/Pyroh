const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { readJson, writeJson } = require('../jsonFile')
const { syncDirectorySync } = require('../storageFs')
const { VERSION, UUID, RUN, invalid, matches, groupType, targetIdentity, names } = require('./layout')

const missing = Symbol('missing')
const dimensions = {
  runId: RUN,
  continuationOf: RUN,
  role: /^[A-Za-z0-9_-]{1,128}$/,
  phase: /^[A-Za-z0-9_-]{1,128}$/,
  cycle: Number,
  round: Number,
  attempt: Number,
  memberId: /^[A-Za-z0-9_-]{1,64}$/,
  ticketId: UUID,
  executionId: UUID,
  epicId: UUID,
}

// Identity includes the role and attempt, even when two entries share a turn.
// Only exact session contributions can charge a turn to the group.
const referenceEntry = (owner, target, input) => {
  if (!['contribution', 'navigation', 'prior', 'reservation'].includes(input?.kind)) throw invalid('Invalid reference kind')
  for (const field of Object.keys(input)) {
    if (!['kind', 'key'].includes(field) && !Object.hasOwn(dimensions, field)) throw invalid('Unknown reference field')
  }
  const entry = { kind: input.kind }
  for (const [field, pattern] of Object.entries(dimensions)) {
    const value = input[field]
    if (value === undefined) continue
    if (pattern === Number ? !Number.isSafeInteger(value) || value < 0 : !matches(value, pattern)) {
      throw invalid(`Invalid reference ${field}`)
    }
    entry[field] = value
  }
  if (target.type === 'session' && entry.kind === 'contribution' && !entry.runId) throw invalid('Missing contribution run id')
  if (target.type !== 'session' && entry.runId) throw invalid('Only session references have turn ids')
  const key = createHash('sha256').update(JSON.stringify([owner.workspaceId, owner.type, owner.id, target.type, target.id, entry])).digest('hex')
  if (input.key !== undefined && input.key !== key) throw invalid('Invalid reference key')
  return { key, ...entry }
}

const createReferences = (owner, locate, change) => {
  const identify = target => targetIdentity(owner.workspaceId, target)
  const fileFor = target => locate(`${target.type}s`, `${target.id}.json`)
  const readReference = value => {
    const target = identify(value)
    const record = readJson(fileFor(target), missing)
    if (record === missing) return null
    if (record?.version !== VERSION || record.workspaceId !== owner.workspaceId || record.type !== owner.type ||
        (record.target?.workspaceId !== undefined && record.target.workspaceId !== owner.workspaceId) ||
        record.id !== owner.id || record.target?.type !== target.type || record.target.id !== target.id ||
        !Array.isArray(record.entries)) throw new Error('Invalid group reference record')
    const keys = new Set()
    for (const entry of record.entries) {
      if (!entry?.key || keys.has(entry.key)) throw new Error('Missing or duplicate reference key')
      keys.add(referenceEntry(owner, target, entry).key)
    }
    return record
  }

  const listReferences = (type, onError) => {
    const types = type === undefined
      ? names(locate()).filter(name => name.endsWith('s')).map(name => name.slice(0, -1))
      : [type]
    return types.flatMap(type => {
      if (type !== 'session') groupType(type)
      return names(locate(`${type}s`)).filter(name => name.endsWith('.json'))
        .map(name => {
          try { return readReference({ type, id: name.slice(0, -5) }) }
          catch (error) {
            if (!onError) throw error
            onError(error)
            return null
          }
        }).filter(Boolean)
    })
  }

  const addReference = (value, input) => {
    const target = identify(value)
    const entry = referenceEntry(owner, target, input)
    const record = readReference(target) || { version: VERSION, ...owner, target, entries: [] }
    if (!record.entries.some(item => item.key === entry.key)) {
      record.entries.push(entry)
      change(target, () => writeJson(fileFor(target), record))
    }
    return entry
  }

  const removeReference = (value, key) => {
    const target = identify(value)
    const record = readReference(target)
    if (!record) return false
    const entries = key === undefined ? [] : record.entries.filter(item => item.key !== key)
    if (entries.length === record.entries.length) return false
    const file = fileFor(target)
    change(target, () => {
      if (entries.length) writeJson(file, { ...record, entries })
      else {
        fs.unlinkSync(file)
        syncDirectorySync(path.dirname(file))
      }
    })
    return true
  }

  return { readReference, listReferences, addReference, removeReference }
}

module.exports = { createReferences, referenceEntry }
