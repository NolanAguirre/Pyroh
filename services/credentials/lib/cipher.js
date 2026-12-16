import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { constants, lstatSync, mkdirSync, openSync, fstatSync, readFileSync, writeFileSync, closeSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CREDENTIALS_KEY_DIR = process.env.CREDENTIALS_KEY_DIR
const localDirectory = fileURLToPath(new URL('../../../infrastructure/credentials/private', import.meta.url))

const fingerprint = key => createHash('sha256').update(key).digest()

const readKey = path => {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 ||
        (stat.mode & 0o777) !== 0o600 || stat.size !== 32) throw new Error('invalid_key_file')
    const key = readFileSync(fd)
    if (key.length !== 32) throw new Error('invalid_key_file')
    return key
  } finally {
    closeSync(fd)
  }
}

// Bind the envelope to immutable identities so ciphertext cannot be moved across accounts or revisions.
const context = (scope, version, keyId) => Buffer.from(JSON.stringify([
  'credentials-v1', scope.providerId, scope.accountId, scope.purpose, scope.credentialId,
  version.id, version.revision, version.operation, keyId.toString('hex')
]))

export const createCipher = requiredKeys => {
  const directory = CREDENTIALS_KEY_DIR ?? localDirectory
  if (!isAbsolute(directory)) throw new Error('invalid_key_directory')
  const initialize = CREDENTIALS_KEY_DIR === undefined && requiredKeys.length === 0
  if (initialize) mkdirSync(directory, { recursive: true, mode: 0o700 })
  const stat = lstatSync(directory)
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700) {
    throw new Error('invalid_key_directory')
  }

  const path = join(directory, 'active')
  const loadActive = () => {
    try {
      return readKey(path)
    } catch (error) {
      if (!initialize || error.code !== 'ENOENT') throw error
      const key = randomBytes(32)
      writeFileSync(path, key, { flag: 'wx', mode: 0o600, flush: true })
      return key
    }
  }
  const active = loadActive()
  const keyId = fingerprint(active)
  const keys = new Map([[keyId.toString('hex'), active]])
  for (const id of requiredKeys) {
    if (id.equals(keyId)) continue
    const name = id.toString('hex')
    const key = readKey(join(directory, name + '.key'))
    if (!fingerprint(key).equals(id)) throw new Error('key_mismatch')
    keys.set(name, key)
  }

  const seal = (scope, version, secret) => {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', active, nonce)
    cipher.setAAD(context(scope, version, keyId))
    const ciphertext = Buffer.concat([cipher.update(secret), cipher.final()])
    return { keyId, nonce, ciphertext, tag: cipher.getAuthTag() }
  }

  const open = (scope, version) => {
    const key = keys.get(version.key_id.toString('hex'))
    if (!key) throw new Error('missing_key')
    const decipher = createDecipheriv('aes-256-gcm', key, version.nonce)
    decipher.setAAD(context(scope, version, version.key_id))
    decipher.setAuthTag(version.auth_tag)
    const secret = decipher.update(version.ciphertext)
    try {
      decipher.final()
      return secret
    } catch {
      secret.fill(0)
      throw new Error('invalid_envelope')
    }
  }

  const destroy = () => {
    for (const key of keys.values()) key.fill(0)
    keys.clear()
  }

  return { seal, open, destroy }
}
