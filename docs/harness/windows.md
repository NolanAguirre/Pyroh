# Set up Harness on native Windows

Use PowerShell on Windows. Choose the [source launcher](#run-from-source) for the browser UI, Kanban, integrated terminal, editor, Git and Harness MCP. Choose the [packaged CLI](#use-the-packaged-cli) to work from PowerShell without starting the UI.

The launcher requires Windows Node.js. WSL uses Linux tools and paths. Keep Windows dependencies in a Windows checkout and avoid sharing `node_modules` with WSL.

## Prerequisites

| Tool | When you need it |
| --- | --- |
| Sqitch with SQLite support and `sqlite3.exe` | Both paths use a Sqitch-managed SQLite database. Make `sqitch` and `sqlite3` available on the Windows `PATH`. |
| PostgreSQL 14, `psql.exe` and Sqitch with PostgreSQL support | The source launcher runs Kanban locally. Start PostgreSQL before setup and make sure `psql.exe` is on `PATH`. |
| NATS Server with JetStream | Agent turns publish prompts to NATS. For the source launcher, put `nats-server.exe` on `PATH` or supply `HARNESS_NATS_URL` for an existing broker. The packaged CLI needs a running broker. |
| Git for Windows | Source setup may clone the component library over SSH. Git operations also need `git.exe` on `PATH`. |
| Windows x64 Node.js with npm | Use Node.js 22.13 or newer for source setup. Building the CLI package requires x64 Node.js 26 or newer. The packaged CLI includes its own runtime. |
| Python 3, Visual Studio Build Tools with **Desktop development with C++**, and the Windows SDK | Source setup may need to compile the terminal's native `node-pty` bindings. |

Open a new PowerShell window after changing `PATH`. Use a writable directory under your Windows home folder for projects. Harness restricts workspace paths to that folder and its descendants.

## Run from source

Start in the Harness repository root. Setup looks for `component-library\src\index.js` in the checkout or in a sibling `component-library` directory. If neither exists and there is no staged copy, setup clones `git@github.com:NolanAguirre/component-library.git`. Arrange SSH access or supply the sibling checkout first. A Git symlink checked out as a text file can stay in place.

Kanban defaults to PostgreSQL at `localhost:5432` with user `postgres`. Setup connects to the `postgres` database, creates `kanban` if missing and deploys its schema. The role needs permission to install `citext` and `pg_trgm`. For password authentication, put an entry such as `localhost:5432:*:postgres:your-password` in `%APPDATA%\postgresql\pgpass.conf`. Replace the placeholder with your password and keep that file private.

To change the connection, set `PGHOST`, `PGPORT`, `PGUSER` and `PGDATABASE` in the selected profile under `db\kanban\env-dir`. The API uses these settings unless you supply a separate TCP `DATABASE_URL` under `services\kanban\env-dir`. Keep that URL pointed at the same database.

```powershell
node .\scripts\windows setup
```

Setup deploys the local Sqitch targets in `db\harness` and `db\kanban`, installs npm dependencies, stages and builds the UI under `dist\windows`, and prepares the backend services. Let setup finish successfully before starting Harness.

```powershell
node .\scripts\windows start
```

Open the URL printed by the launcher, normally [http://127.0.0.1:6060/harness/](http://127.0.0.1:6060/harness/). Leave PowerShell open. **Ctrl+C stops the stack and its terminal shells.** Save any work in those shells first.

Open Kanban and enter a display name. Boards and cards live in PostgreSQL. Attachments default to `$HOME\.harness\kanban`. Back up both locations together.

For later launches, use `start` alone. Rerun `setup` after changes to the UI, staged packages, dependencies or database migrations. The browser serves a built preview without hot reload. The preview accepts local requests only and provides no remote machine routing. Integrated terminals use `ComSpec`, normally `cmd.exe`.

To use the CLI from the same checkout, open a second PowerShell window at the repository root and run `node .\services\harness\bin\harness --help`. Use that command prefix in place of `.\harness.exe` in the examples below.

## Use the packaged CLI

If you already have the Windows x64 distribution, extract the entire folder to a writable location. Keep `harness.exe`, `node.exe`, `services`, `packages` and `db` together. The executable launches CLI commands. It does not start the browser stack or a NATS server.

To produce the distribution yourself, run these commands from the source root with Windows x64 Node.js 26 or newer.

```powershell
Push-Location .\services\harness
npm.cmd run build:windows
Pop-Location
Set-Location .\dist\windows-x64
```

### Prepare the database and broker

Run the following from the folder containing `harness.exe`. The package includes migrations and omits live databases and personal profiles. Deploy on first use and after updating the package.

```powershell
Push-Location .\db\harness
sqitch deploy --target local
Pop-Location
```

Continue only if deployment succeeds. The local target creates or updates `db\harness\harness.sqlite`. To reuse an existing, migrated Harness database instead, set `$env:HARNESS_DB_PATH` to its absolute filename. Setting this variable does not redirect Sqitch's `local` target.

The CLI expects NATS at `nats://127.0.0.1:6099` by default. If the source launcher is already running with its default broker, leave it running. Otherwise, point `$env:HARNESS_NATS_URL` at an existing JetStream broker or run a local broker in a separate PowerShell window and leave it open.

```powershell
nats-server.exe --addr 127.0.0.1 --port 6099 --jetstream --store_dir "$HOME\.harness\jetstream"
```

### Start a session

The distribution includes Codex. For the example below, sign in with the bundled executable from the distribution root. You can also use `HARNESS_CODEX_API_KEY` or select another executable with `HARNESS_CODEX_BIN`.

```powershell
.\services\harness\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe login
```

Replace `$HOME\src\my-project` with an existing project directory. These commands create a workspace and a read-only Codex session, then pass the returned IDs to the next command.

```powershell
$workspace = .\harness.exe workspace create --name my-project --cwd "$HOME\src\my-project" | ConvertFrom-Json
$session = .\harness.exe session create --workspace $workspace.id --provider codex --sandbox read-only | ConvertFrom-Json
.\harness.exe ask $session.id --prompt "How is this project organized?"
```

Use `.\harness.exe workspace list` and `.\harness.exe list` to find existing IDs. Use `.\harness.exe --help` for provider options and commands. Windows starts detached runs locally. Use `status <sid>` or `stop <sid>` with the session ID to manage them.

## Settings and Linux spellcheck

The launcher reads each component's `env-dir\default` files, then personal overrides. The profile name comes from `ENV_USER`, then `USER`, then `USERNAME`. Set `$env:ENV_USER = 'personal'` before launch to select a specific profile. Use one UTF-8 file per setting, named after the variable with no extension. Put only the value in the file. Profile files override matching defaults and shell values.

For example, put the Linux spellcheck service's base URL in `services\harness\env-dir\personal\HARNESS_SPELLCHECK_URL` for that profile. Harness appends `/generate`. Leave the value empty until the Linux service is ready. The source launcher disables spellcheck by default. It installs the shared JavaScript package locally and leaves the generation service on Linux.

The CLI reads `services\harness\env-dir` relative to its installation, or the directory named by `HARNESS_ENV_DIR`. Both paths default to `$HOME\.harness` for session and workspace files. Separate installations can therefore see the same files while using different SQLite databases.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| `This launcher requires native Windows Node.js` | Open Windows PowerShell and use the Windows installation of Node.js. |
| Sqitch fails or Harness reports a missing database | Make sure Windows can find Sqitch, its SQLite driver and `sqlite3.exe`. Run source setup from the repository root or deploy from the package's `db\harness` directory. Remove a stale `HARNESS_DB_PATH` override if using the local target. |
| `node-pty preparation failed` | Install the native build tools above, reopen PowerShell and rerun source setup with the same Windows Node.js installation used to launch Harness. |
| `Invalid or duplicate PORT` or `EADDRINUSE` | Stop the conflicting process or set a unique `PORT` in the affected component's profile. Defaults are UI 6060, Harness 6000, Kanban 6011, MCP 6020, terminal 6003, editor 6004, Git 6005 and NATS 6099. |
| `A terminal host already owns this HARNESS_WRITE_DIR` | Return to the original launcher and stop it with Ctrl+C before restarting. Changing the HTTP port alone leaves the terminal host running. |
| `Failed to publish prompt` | Make sure the broker is running and that the CLI and launcher use the intended address. Set `HARNESS_NATS_URL` in each PowerShell window if using a custom broker. |
| `env-dir not found` or missing modules beside `harness.exe` | Restore the full distribution directory and remove or correct any stale `HARNESS_ENV_DIR` override. |
