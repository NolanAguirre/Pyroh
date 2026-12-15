const { spawn } = require('node:child_process')
const { mkdirSync, writeFileSync } = require('node:fs')
const { homedir } = require('node:os')
const path = require('node:path')

const capacity = (value, fallback) => {
  if (!value) return fallback
  if (!/^[0-9]{1,12}$/.test(value) || Number(value) === 0) {
    throw new Error('JetStream capacity must be between 1 and 999999999999 bytes.')
  }
  return Number(value)
}

// Mirror services/nats/start without sh or s6-envdir. Prompt publication
// still needs the broker when Windows spawns agents directly.
const startBroker = (root, { cwd, env }) => {
  const store = path.join(homedir(), '.' + path.basename(root), 'jetstream')
  const config = path.join(root, 'dist/windows/nats.conf')
  mkdirSync(store, { recursive: true })
  writeFileSync(config, `jetstream {
    max_file_store: ${capacity(env.JETSTREAM_MAX_FILE_BYTES, 1073741824)}
    max_memory_store: ${capacity(env.JETSTREAM_MAX_MEMORY_BYTES, 67108864)}
    sync_interval: always
}
`)
  return spawn('nats-server.exe', [
    '--addr', env.HOST, '--port', env.PORT, '--jetstream', '--store_dir', store, '--config', config,
  ], { cwd, env, stdio: 'inherit', windowsHide: true })
}

module.exports = { startBroker }
