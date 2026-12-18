const path = require('node:path')
const { once } = require('node:events')

// Windows terminates a process on child.kill(). Use IPC for the normal shutdown
// so the services can run their own cleanup, including on loss of the launcher.
const run = async () => {
  const [, , name, ports] = process.argv
  const ui = name === 'ui'
  const entry = ['harness-mcp', 'kanban'].includes(name) ? 'index.js' : 'src/server/index.js'
  const started = ui ? require('./ui').start(JSON.parse(ports)) : require(path.resolve(entry)).start()
  const server = started.then ? await started : started
  const stop = () => {
    if (ui) return server.close()
    if (!process.emit('SIGTERM')) {
      server.close()
      server.closeAllConnections()
    }
  }
  if (!process.connected) return stop()
  process.once('disconnect', stop)
  if (!ui && !server.listening) await once(server, 'listening')
  if (process.connected) process.send('listening')
}

run().catch(error => {
  console.error(error.message)
  process.exit(1)
})
