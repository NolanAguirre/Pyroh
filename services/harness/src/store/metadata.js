const path = require('path')
const paths = require('./paths')
const { ensureDir, readJson, writeJson } = require('./jsonFile')
const fileLock = require('./fileLock')
const UNCHANGED = Symbol('unchanged')

const requireObject = (value, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  return value
}

const readMetadata = (file) => {
  try {
    const metadata = requireObject(readJson(file, {}), 'Metadata')
    for (const section of ['ui', 'sessionDefaults', 'modelSettings', 'remotes']) {
      if (Object.hasOwn(metadata, section)) requireObject(metadata[section], `Metadata section ${section}`)
    }
    return metadata
  } catch (error) {
    throw Object.assign(new Error(`Could not read settings from ${file}: ${error.message}`), { status: 500, cause: error })
  }
}

const withMetadata = (writeDir, callback) => {
  const file = paths.metadataFile(writeDir)
  ensureDir(path.dirname(file))
  const lock = fileLock.acquire(`${file}.lock`)
  try {
    return callback(readMetadata(file), file)
  } finally {
    lock.release()
  }
}

const sectionValue = (metadata, section, legacy) => requireObject(
  Object.hasOwn(metadata, section) ? metadata[section] : legacy ? legacy() : {},
  `Settings section ${section}`,
)

const readSection = (section, { writeDir, legacy, initialize = true } = {}) => {
  const metadata = readMetadata(paths.metadataFile(writeDir))
  if (Object.hasOwn(metadata, section)) return metadata[section]
  if (!initialize) return {}
  // Re-read under the shared lock so migration cannot replace another writer's settings.
  return withMetadata(writeDir, (current, file) => {
    const value = sectionValue(current, section, legacy)
    if (!Object.hasOwn(current, section)) writeJson(file, { ...current, [section]: value })
    return value
  })
}

const updateSection = (section, update, { writeDir, legacy } = {}) => withMetadata(writeDir, (metadata, file) => {
  const current = sectionValue(metadata, section, legacy)
  const value = update(current)
  if (value === UNCHANGED) return current
  requireObject(value, `Settings section ${section}`)
  writeJson(file, { ...metadata, [section]: value })
  return value
})

module.exports = { readSection, updateSection, UNCHANGED }
