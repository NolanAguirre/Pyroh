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
  'services/harness': {
    ...listener,
    HARNESS_BASE_PATH: setting('Sets the base directory for resolving relative workspace paths.'),
    HARNESS_WORKSPACE_PARENT: setting('Sets the parent directory for newly created workspaces.'),
    HARNESS_WRITE_DIR: system('Sets the root for Harness session files and other local state.'),
    HARNESS_DB_PATH: system('Selects the Harness SQLite database and helps identify this instance on NATS.'),
    HARNESS_PUBLIC_URL: system('Sets the public Harness base URL used for callbacks and API requests.'),
    HARNESS_ANALYTICS_URL: system('Connects Harness to analytics for notifications and queries when set.'),
    HARNESS_CATEGORIZER_URL: system('Connects Harness to the categorizer for automatic naming when session naming is enabled.'),
    HARNESS_SPELLCHECK_URL: system('Enables spellcheck requests by supplying the spellcheck service URL.'),
    HARNESS_SPELLCHECK_TIMEOUT_MS: setting('Limits how long Harness waits for spellcheck, in milliseconds.'),
    HARNESS_MEMORY_URL: system('Supplies the memory search endpoint used to retrieve context for queued messages.'),
    HARNESS_MEMORY_TIMEOUT_MS: setting('Limits how long Harness waits for queued-message memory retrieval, in milliseconds.'),
    HARNESS_MEMORY_MCP_URL: system('Supplies the memory MCP endpoint for runs allowed to create memories.'),
    HARNESS_MCP_URL: system('Supplies the built-in MCP endpoint for authenticated agent and workspace tools.'),
    HARNESS_DEVID_MCP_URL: system('Supplies the development ID endpoint for prefetch and for workspace tools exposed through the built-in MCP service.'),
    HARNESS_NATS_URL: system('Overrides the broker URL otherwise derived from the NATS component’s host and port files.'),
    HARNESS_SPAWN_TIMEOUT_MS: setting('Limits how long Harness waits for a NATS spawn reply, in milliseconds.'),
    HARNESS_TERMINAL_URL: system('Sets the terminal API endpoint used to prepare a workspace terminal.'),
    HARNESS_ENV_DIR: system('Selects the env directory reloaded when Harness launches a detached child.'),
    HARNESS_BRIEFING_MODEL: setting('Selects the initial briefing model until a saved model setting overrides it.'),
    HARNESS_SUMMARIZER_MODEL: setting('Selects the initial summarization model until a saved model setting overrides it.'),
    HARNESS_KANBAN_MODEL: setting('Selects the initial Kanban model until a saved model setting overrides it.'),
    HARNESS_CLAUDE_BIN: setting('Overrides the Claude executable bundled with the agent SDK.'),
    HARNESS_CODEX_BIN: setting('Overrides the Codex executable selected by Harness.'),
    HARNESS_GROK_BIN: setting('Overrides the Grok executable selected by Harness.'),
    HARNESS_CODEX_REQUEST_TELEMETRY: flag('Set to 0 to disable Codex request telemetry for Harness runs.'),
    HARNESS_CODEX_HOME: setting('Selects the Codex configuration and login directory for Harness runs.'),
    CODEX_HOME: setting('Supplies the inherited Codex home for CLI login when HARNESS_CODEX_HOME is unset.'),
    HARNESS_CODEX_API_KEY: credential('Logs the Codex app server in with an explicit API key.', 'Codex runs use Harness API-key login in place of an existing CLI login.'),
    CURSOR_API_KEY: credential('Supplies an explicit API key for Cursor agents, model listing and SDK usage queries.', 'Cursor features are used and the SDK has no other usable credentials.'),
    CLAUDE_CONFIG_DIR: setting('Selects the Claude configuration and login directory used by the provider and its quota reader.'),
    ANTHROPIC_API_KEY: credential('Passes an Anthropic API key to Claude agent runs.', 'Claude runs use direct Anthropic API-key authentication.'),
    ANTHROPIC_AUTH_TOKEN: credential('Passes a bearer token to the endpoint used by Claude agent runs.', 'The configured Claude endpoint uses bearer-token authentication.'),
    CLAUDE_CODE_OAUTH_TOKEN: credential('Passes an explicit Claude Code OAuth token to Claude agent runs.', 'Claude runs use an explicit OAuth token in place of a stored login.'),
    ANTHROPIC_BASE_URL: setting('Overrides the Anthropic API base URL passed to Claude.'),
    CLAUDE_CODE_USE_BEDROCK: flag('Selects Amazon Bedrock for Claude runs and uses the provider’s AWS authentication.'),
    CLAUDE_CODE_USE_VERTEX: flag('Selects Google Vertex AI for Claude runs and uses the provider’s Google Cloud authentication.'),
    CLAUDE_CODE_USE_FOUNDRY: flag('Selects Microsoft Foundry for Claude runs and uses the provider’s Azure authentication.'),
    OPENAI_ADMIN_KEY: credential('Authorizes OpenAI organization cost and speech usage queries.', 'OpenAI organization usage reporting is used.'),
    OPENAI_ORG_ID: setting('Adds an optional organization ID to OpenAI usage requests.'),
    CURSOR_ADMIN_API_KEY: credential('Authorizes Cursor team spending queries.', 'Team spending is requested instead of the local agent usage fallback.'),
    ANTHROPIC_ADMIN_API_KEY: credential('Authorizes Anthropic organization cost queries.', 'Anthropic organization cost reporting is used.'),
    XAI_MANAGEMENT_API_KEY: credential('Authorizes xAI billing requests for the team selected by XAI_TEAM_ID.', 'xAI team billing is used and XAI_TEAM_ID identifies the team.'),
    XAI_TEAM_ID: setting('Identifies the xAI team required alongside XAI_MANAGEMENT_API_KEY for billing queries.'),
    VOICE_USAGE_DIR: system('Selects the directory from which Harness reads local voice usage history.'),
    HARNESS_LOG_FILE: system('Identifies an existing Harness log capture so a detached child can avoid capturing it twice.'),
    HARNESS_LOCK_FILE: system('Identifies the lock file passed to a child that inherits a session lock.'),
    HARNESS_LOCK_CONTROL: system('Transfers the control endpoint for an inherited session lock.'),
    HARNESS_LOCK_STATUS: system('Transfers the status endpoint for an inherited session lock.'),
    HARNESS_MAINTENANCE_WORKER: system('Marks a maintenance worker so it uses a longer SQLite busy timeout.'),
  },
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
