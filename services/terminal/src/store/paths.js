const { createHash } = require('crypto')
const path = require('path')
const config = require('../config')

const terminalsDir = (writeDir = config.writeDir) => path.join(writeDir, 'terminal')

const terminalDir = (terminalId, writeDir = config.writeDir) => {
  const id = path.basename(String(terminalId))
  if (!id || id === '.' || id === '..' || id !== String(terminalId)) {
    throw new Error('Invalid terminal id')
  }
  return path.join(terminalsDir(writeDir), id)
}

const terminalMetaFile = (terminalId, writeDir = config.writeDir) =>
  path.join(terminalDir(terminalId, writeDir), 'metadata.json')

const preparedHistoryFile = (terminalId, writeDir = config.writeDir) =>
  path.join(terminalDir(terminalId, writeDir), 'prepared-history.json')

const terminalGroupsFile = (writeDir = config.writeDir) =>
  path.join(terminalsDir(writeDir), 'groups.json')

const terminalStartupFile = (writeDir = config.writeDir) =>
  path.join(terminalsDir(writeDir), 'startup.txt')

const terminalPreparationFile = (ticket, writeDir = config.writeDir) => {
  if (typeof ticket !== 'string' || !/^[a-f0-9]{64}$/.test(ticket)) throw Object.assign(new Error('Invalid preparation ticket'), { httpStatus: 400 })
  return path.join(terminalsDir(writeDir), 'preparations', `${ticket}.json`)
}

const ptyHostSocket = (writeDir = config.writeDir) => {
  const dir = terminalsDir(writeDir)
  if (process.platform !== 'win32') return path.join(dir, 'pty-host.sock')
  // Pipe names share a machine-wide namespace and cannot contain path separators.
  const key = createHash('sha256').update(path.resolve(dir).toLowerCase()).digest('hex')
  return '\\\\.\\pipe\\harness-pty-' + key
}

const ptyHostPidFile = (writeDir = config.writeDir) => path.join(terminalsDir(writeDir), 'pty-host.pid')

const ptyHostLog = (writeDir = config.writeDir) => path.join(terminalsDir(writeDir), 'pty-host.log')

module.exports = {
  terminalsDir,
  terminalDir,
  terminalMetaFile,
  preparedHistoryFile,
  terminalGroupsFile,
  terminalStartupFile,
  terminalPreparationFile,
  ptyHostSocket,
  ptyHostPidFile,
  ptyHostLog,
}
