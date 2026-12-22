const { readFile } = require('./envFiles')
const inherited = require('./inheritance').readInherited()

const shellValue = (key, harnessFiles) => {
  if (!inherited.has(key)) return { source: 'unset', configured: false }
  const hint = inherited.get(key)
  // If the Harness launcher replaced a value, only its original presence and
  // boolean state are known. Never attribute the Harness value to a sibling.
  const shadowed = harnessFiles.overrides.has(key) || harnessFiles.defaults.has(key)
  const value = shadowed && hint === 'present' ? undefined : shadowed ? hint : process.env[key]
  return { source: 'environment', configured: hint !== '', value }
}

const fileValue = async (files, key) => {
  const override = files.overrides.has(key)
  const entry = override ? files.overrides.get(key) : files.defaults.get(key)
  if (!entry) return null
  const source = override ? 'profile' : 'default'
  if (!entry.isFile()) return { source, configured: false, unmanaged: true }
  const raw = await readFile(override ? files.profileDir : files.defaultsDir, key)
  const value = raw.replace(/\n+$/, '')
  return { source, configured: Boolean(value.trim()), value }
}

const effectiveValue = async (component, key, files, harnessFiles) => {
  const shell = shellValue(key, harnessFiles)
  if (component === 'services/wavenet' && shell.source === 'environment') return shell
  const own = await fileValue(files, key)
  if (own) return own
  if (component === 'services/agent-spawn' || component === 'services/harness-mcp') {
    const shared = await fileValue(harnessFiles, key)
    if (shared) return { ...shared, source: 'environment' }
  }
  return shell
}

module.exports = { effectiveValue }
