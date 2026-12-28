const { componentFiles, profileName, readFile } = require('../setup/envFiles')

// Read only the requested service credential. Never load a sibling's environment.
const serviceKey = async (component, ...names) => {
  let profile
  try { profile = profileName() } catch { profile = 'default' }
  try {
    const { profileDir, defaultsDir, overrides, defaults } = await componentFiles(component, profile)
    for (const name of names) {
      const directory = overrides.has(name) ? profileDir : defaults.has(name) ? defaultsDir : null
      if (!directory) continue
      const value = (await readFile(directory, name)).trim()
      if (value) return value
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  return ''
}

module.exports = { serviceKey }
