import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { request } from 'node:http'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { errors, maxSecretBytes, tokenBytes } from './protocol.js'

const directory = fileURLToPath(new URL('../runtime', import.meta.url))
const socketPath = directory + '/credentials.sock'

// The local supervisor and clients share a trusted OS owner. Do not redirect
// requests to a caller-selected endpoint or accept a public runtime directory.
const requirePrivateSocket = () => {
  try {
    const parent = lstatSync(directory)
    const socket = lstatSync(socketPath)
    if (parent.isDirectory() && socket.isSocket() &&
        parent.uid === process.getuid() && socket.uid === parent.uid &&
        !(parent.mode & 0o077) && !(socket.mode & 0o077)) return
  } catch {}
  throw new Error('credentials_unavailable')
}

const readToken = (path, body) => {
  let fd
  try {
    if (!isAbsolute(path)) throw new Error()
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 ||
        ![0o400, 0o600].includes(stat.mode & 0o777) || stat.size !== tokenBytes ||
        readSync(fd, body, 0, tokenBytes, 0) !== tokenBytes) throw new Error()
  } catch {
    throw new Error('identity_unavailable')
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

const send = (path, binding, body, signal) => new Promise((resolve, reject) => {
  const req = request({
    socketPath, path, method: 'POST', agent: false, signal,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': body.length,
      'X-Credential-Binding': JSON.stringify(binding)
    }
  }, resolve)
  req.once('error', () => reject(new Error('credentials_unavailable')))
  req.end(body, () => body.fill(0))
})

const decode = (response, bytes) => {
  if (response.headers['content-type'] !== 'application/json') throw new Error('credentials_unavailable')
  const data = JSON.parse(bytes.toString('utf8'))
  if (response.statusCode !== 200) {
    if (errors.get(data.error) === response.statusCode) throw new Error(data.error)
    throw new Error('credentials_unavailable')
  }
  if (data.masked !== '********' && data.removed !== true) throw new Error('credentials_unavailable')
  return data
}

export const exchange = async (kind, action, binding, secret, signal, output) => {
  const body = Buffer.alloc(tokenBytes + (secret?.length ?? 0))
  try {
    requirePrivateSocket()
    readToken(kind.tokenPath, body)
    secret?.copy(body, tokenBytes)
    secret?.fill(0)
    const response = await send('/v1/' + kind.name + '/' + action, binding, body, signal)
    let length = 0
    for await (const chunk of response) {
      try {
        if (length + chunk.length > maxSecretBytes) throw new Error('credentials_unavailable')
        chunk.copy(output, length)
        length += chunk.length
      } finally {
        chunk.fill(0)
      }
    }
    if (!response.complete || !length) throw new Error('credentials_unavailable')
    const bytes = output.subarray(0, length)
    if (action !== 'use' || response.statusCode !== 200) return decode(response, bytes)
    if (response.headers['content-type'] !== 'application/octet-stream' ||
        Number(response.headers['content-length']) !== length) throw new Error('credentials_unavailable')
    return bytes
  } catch (error) {
    if (errors.has(error.message) || error.message === 'identity_unavailable') throw error
    throw new Error('credentials_unavailable')
  } finally {
    body.fill(0)
  }
}
