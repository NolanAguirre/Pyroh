const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const root = path.resolve(__dirname, '../../../..')
const envName = /^[A-Za-z_][A-Za-z0-9_]*$/

async function projectComponents() {
  const components = []
  for (const group of ['db', 'services', 'ui', 'infrastructure']) {
    const directory = path.join(root, group)
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const component = path.join(group, entry.name)
      const defaults = await fs.lstat(path.join(root, component, 'env-dir/default')).catch(err => {
        if (err.code !== 'ENOENT') throw err
      })
      if (defaults?.isDirectory()) components.push(component)
    }
  }
  return components.sort()
}

function profileName() {
  const name = process.env.ENV_USER || process.env.USER
  if (!name?.trim() || name.startsWith('.') || /[/\\\x00-\x1f]/.test(name) || name.toLowerCase() === 'default') {
    throw new Error('Set ENV_USER to a personal profile name before using Setup.')
  }
  return name
}

async function listFiles(directory, optional = false) {
  let entries
  try {
    // The API must only access real env directories inside this checkout.
    if (await fs.realpath(directory) !== directory) throw new Error('Setup cannot use a linked env directory.')
    entries = await fs.readdir(directory, { withFileTypes: true })
  } catch (err) {
    if (optional && err.code === 'ENOENT') return new Map()
    throw err
  }
  return new Map(entries.filter(entry => envName.test(entry.name)).map(entry => [entry.name, entry]))
}

async function componentFiles(component, profile) {
  const directory = path.join(root, component, 'env-dir')
  const defaultsDir = path.join(directory, 'default')
  const profileDir = path.join(directory, profile)
  const defaults = await listFiles(defaultsDir)
  const overrides = await listFiles(profileDir, true)
  return { defaultsDir, profileDir, defaults, overrides }
}

async function readFile(directory, key) {
  const file = await fs.open(path.join(directory, key), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!(await file.stat()).isFile()) throw new Error(`Expected a regular env file for ${key}.`)
    return await file.readFile('utf8')
  } finally {
    await file.close()
  }
}

async function ensureProfile(directory) {
  try {
    await fs.mkdir(directory, { mode: 0o700 })
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
  }
  if (await fs.realpath(directory) !== directory || !(await fs.stat(directory)).isDirectory()) {
    throw new Error('Setup requires a regular profile directory.')
  }
}

async function writeFile(directory, key, value, onlyMissing) {
  const destination = path.join(directory, key)
  // Loaders skip dotfiles. Publish only complete, owner-readable values.
  const temporary = path.join(directory, `.setup-${randomUUID()}`)
  try {
    await fs.writeFile(temporary, value, { flag: 'wx', mode: 0o600 })
    if (onlyMissing) {
      try {
        await fs.link(temporary, destination)
      } catch (err) {
        if (err.code === 'EEXIST') return false
        throw err
      }
    } else {
      await fs.rename(temporary, destination)
    }
    return true
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

async function copyDefaults(files) {
  const { defaultsDir, defaults, profileDir, overrides } = files
  await ensureProfile(profileDir)
  let created = 0
  for (const [key, entry] of defaults) {
    if (overrides.has(key) || !entry.isFile()) continue
    const value = await readFile(defaultsDir, key)
    if (await writeFile(profileDir, key, value, true)) created++
  }
  return created
}

async function writeChanges(changes) {
  const prepared = []
  for (const { files, key, value } of changes) {
    const directory = files.profileDir
    await ensureProfile(directory)
    const previous = files.overrides.has(key) ? await readFile(directory, key) : null
    prepared.push({ directory, key, value, previous })
  }

  const applied = []
  try {
    for (const change of prepared) {
      const { directory, key, value, previous } = change
      if (!await writeFile(directory, key, value, previous === null)) {
        throw Object.assign(new Error(`${key} was created concurrently. Reload Setup before saving.`), { status: 409 })
      }
      applied.push(change)
    }
  } catch (err) {
    for (const { directory, key, previous } of applied.reverse()) {
      if (previous === null) await fs.unlink(path.join(directory, key))
      else await writeFile(directory, key, previous, false)
    }
    throw err
  }
}

module.exports = { projectComponents, profileName, componentFiles, readFile, copyDefaults, writeChanges }
