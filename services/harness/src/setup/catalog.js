'use strict'

// Look up a setting with catalog[componentPath][variableName]. Only metadata is stored here.
// "system" covers service wiring, storage layout and values managed by launchers.
const system = description => ({ kind: 'system', description })
const setting = description => ({ kind: 'setting', description })
const flag = description => ({ kind: 'flag', description })
const credential = (description, requiredWhen) => ({ kind: 'credential', description, requiredWhen })

const listener = {
  HOST: system('Sets the network address on which the server listens.'),
  PORT: system('Sets the TCP port on which the server listens.'),
}

const postgres = {
  PGDATABASE: system('Names the database that createdb creates and Sqitch manages.'),
  PGHOST: system('Selects the PostgreSQL host or socket directory for database setup and migrations.'),
  PGPORT: system('Sets the PostgreSQL port for database setup and migrations.'),
  PGUSER: setting('Selects the PostgreSQL role used to create and migrate the database.'),
  PGPASSWORD: credential('Supplies the password for the PostgreSQL role.', 'The server requires a password and no other source such as .pgpass supplies it.'),
}

module.exports = {
  'db/analytics': { ...postgres },
  'db/kanban': { ...postgres },
  'ui/analytics': { ...listener },
  'ui/chatgpt': {
    ...listener,
    API_TARGET: system('Sets the upstream ChatGPT API URL for the Vite development proxy.'),
    EDITOR_API_TARGET: system('Sets the upstream editor API URL for the Vite development proxy.'),
    HARNESS_API_TARGET: system('Sets the upstream Harness API URL for the Vite development proxy.'),
    VOICE_API_TARGET: system('Sets the upstream voice API URL for the Vite development proxy.'),
  },
  'ui/harness': {
    ...listener,
    KANBAN_API_URL: system('Sets the upstream Kanban API URL for the Vite development and preview servers.'),
  },
}
