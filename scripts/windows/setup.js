const { execFileSync } = require('node:child_process')
const { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')

const COMSPEC = process.env.ComSpec || 'cmd.exe'

const command = (cwd, ...args) => execFileSync(COMSPEC, ['/d', '/s', '/c', ...args], {
  cwd, stdio: 'inherit',
})

const install = cwd => command(cwd, 'npm.cmd', 'ci', '--include=dev', '--include=optional', '--ignore-scripts=false')

const stage = (source, destination, files) => {
  mkdirSync(destination, { recursive: true })
  for (const file of files) {
    cpSync(path.join(source, file), path.join(destination, file), { recursive: true })
  }
}

const deployKanban = (cwd, { env, target }) => {
  // psql quotes the database name as both a value and an identifier.
  execFileSync('psql.exe', ['-X', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-v', 'name=' + env.PGDATABASE], {
    cwd, env, stdio: ['pipe', 'inherit', 'inherit'],
    input: `SELECT pg_catalog.format('CREATE DATABASE %I', :'name')
WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname = :'name')
\\gexec
`,
  })

  // Mirror db/kanban/scripts/render-sqitch-config without sh or envsubst.
  const template = readFileSync(path.join(cwd, 'sqitch.config.template'), 'utf8')
  const config = path.join(cwd, 'sqitch.config')
  writeFileSync(config, template.replace('${SQITCH_URI}', 'db:pg://' + target))
  execFileSync(COMSPEC, ['/d', '/s', '/c', 'sqitch', 'deploy', '--target', 'local'], {
    cwd, env: { ...env, SQITCH_CONFIG: config }, stdio: 'inherit',
  })
}

const setup = (root, services, ui, kanban) => {
  // Use the same relative SQLite target as db/harness/Makefile. cmd also
  // resolves Sqitch installations that provide a .bat or .cmd launcher.
  command(path.join(root, 'db/harness'), 'sqitch', 'deploy', '--target', 'local')
  deployKanban(path.join(root, 'db/kanban'), kanban)

  // Git for Windows can leave the tracked component-library link as a text file.
  // Mirror the relative paths used by npm and Vite without replacing that link.
  const output = path.resolve(ui, '../..')
  const library = path.join(output, 'component-library')
  const source = [path.join(root, 'component-library'), path.resolve(root, '../component-library')]
    .find(dir => existsSync(path.join(dir, 'src/index.js')))
  const manifests = ['package.json', 'package-lock.json']
  mkdirSync(output, { recursive: true })
  if (source) {
    stage(source, library, [...manifests, 'src', 'patches'])
  } else if (!existsSync(path.join(library, 'src/index.js'))) {
    execFileSync('git.exe', ['clone', '--depth', '1', 'git@github.com:NolanAguirre/component-library.git', library], {
      stdio: 'inherit',
    })
  }
  install(library)
  // The backend loads spellcheck from the checkout. Stage its installed dependencies too.
  install(path.join(root, 'packages/spellcheck'))
  stage(root, output, ['packages/prompt-triggers', 'packages/spellcheck', 'ui/chat/src'])
  stage(path.join(root, 'ui/harness'), ui, [...manifests, 'vite.config.js', 'index.html', 'public', 'src'])
  install(ui)
  command(ui, 'npm.cmd', 'run', 'build')

  // Includes terminal's native node-pty postinstall.
  for (const name of services) install(path.join(root, 'services', name))
}

module.exports = { setup }
