const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const NPM_EXEC_PATH = process.env.npm_execpath

if (process.platform !== 'win32' || process.arch !== 'x64' || Number(process.versions.node.split('.')[0]) < 26 || !NPM_EXEC_PATH) {
  throw new Error('Run npm run build:windows with Windows x64 Node.js 26 or newer')
}

const root = path.resolve(__dirname, '../../..')
const output = path.join(root, 'dist', 'windows-x64')
const service = path.join(output, 'services/harness')
const executable = path.join(output, 'harness.exe')
const codex = 'services/harness/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'

// Preserve relative imports and plugin discovery. Never copy user profiles or a live database.
const assets = [
  'services/harness/bin/harness',
  'services/harness/src',
  'services/harness/tsconfig.json',
  'services/harness/package.json',
  'services/harness/package-lock.json',
  'services/harness/scripts/hold-file-lock',
  'services/harness/scripts/run-with-env-dir',
  'services/harness/env-dir/default',
  'services/nats/env-dir/default',
  'services/wavenet/pronunciation.js',
  'services/nginx/render-machines.js',
  'packages/prompt-triggers',
  'packages/spellcheck',
  'db/harness/sqitch.conf',
  'db/harness/sqitch.plan',
  'db/harness/deploy',
  'db/harness/revert',
  'db/harness/verify',
  'LICENSE',
]

for (const asset of assets) {
  const target = path.join(output, asset)
  fs.rmSync(target, { recursive: true, force: true })
  fs.cpSync(path.join(root, asset), target, {
    recursive: true,
    filter: source => path.basename(source) !== 'node_modules',
  })
}

const run = args => execFileSync(process.execPath, args, { cwd: service, stdio: 'inherit' })
for (const directory of [service, path.join(output, 'packages/spellcheck')]) {
  run([NPM_EXEC_PATH, 'ci', '--prefix', directory, '--omit=dev', '--include=optional'])
}

// npm can silently skip failed optional installs. These binaries belong in the distribution.
for (const dependency of ['@cursor/sdk-win32-x64', '@anthropic-ai/claude-agent-sdk-win32-x64', '@esbuild/win32-x64']) {
  fs.accessSync(path.join(service, 'node_modules', dependency, 'package.json'))
}
fs.accessSync(path.join(output, codex))

// Child processes use process.execPath for plain Node scripts, not the embedded CLI.
fs.copyFileSync(process.execPath, path.join(output, 'node.exe'))
const build = fs.mkdtempSync(path.join(root, 'dist', 'sea-'))
try {
  const main = path.join(build, 'main.cjs')
  const config = path.join(build, 'sea.json')
  fs.writeFileSync(main, `
const path = require('node:path')
const { createRequire } = require('node:module')
const HARNESS_CODEX_BIN = process.env.HARNESS_CODEX_BIN
if (!HARNESS_CODEX_BIN) process.env.HARNESS_CODEX_BIN = path.join(__dirname, '${codex}')
// Keep the SEA executable for detached launches and the two leading argv
// entries expected by bin/harness. Plain Node helpers use the sibling runtime.
const cli = path.join(__dirname, 'services/harness/bin/harness')
process.argv[0] = process.execPath
process.argv[1] = cli
process.execPath = path.join(__dirname, 'node.exe')
createRequire(__filename)(cli)
`)
  fs.writeFileSync(config, JSON.stringify({ main, output: executable, disableExperimentalSEAWarning: true }))
  run(['--build-sea', config])
  console.log(`Built ${executable}. Keep the entire ${output} directory together.`)
} finally {
  fs.rmSync(build, { recursive: true, force: true })
}
