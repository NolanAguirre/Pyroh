'use strict'

// Look up a setting with catalog[componentPath][variableName]. Only metadata is stored here.
// "system" covers service wiring, storage layout and values managed by launchers.
// Entries scoped to the launcher take effect before it loads the selected profile.
const system = description => ({ kind: 'system', description })
const setting = (description, details) => ({ kind: 'text', description, ...details })
const flag = (description, details) => ({ kind: 'boolean', description, fallback: false, ...details })
const credential = (description, requiredWhen) => ({ kind: 'secret', description, sensitive: true, requiredWhen })

const profileSelector = {
  ...system('Selects the env-dir profile to load at launch, defaulting to the current user.'),
  scope: 'launcher',
}
const profileDirectory = {
  ...system('Selects the env-dir tree that Make loads for this component.'),
  scope: 'launcher',
}

const listener = {
  ENV_USER: profileSelector,
  HOST: system('Sets the network address on which the server listens.'),
  PORT: system('Sets the TCP port on which the server listens.'),
}

const natsClient = {
  HARNESS_NATS_URL: system('Overrides the broker URL otherwise derived from the NATS component’s host and port files.'),
  HARNESS_SPAWN_TIMEOUT_MS: system('Sets the shared NATS spawn request timeout in milliseconds.'),
  HARNESS_DB_PATH: system('Selects the Harness SQLite database and helps identify this instance on NATS.'),
}

const workspaceFiles = {
  ...listener,
  HARNESS_BASE_PATH: system('Sets the base directory used to resolve workspace working directories.'),
  HARNESS_WRITE_DIR: system('Sets the Harness state directory containing workspace metadata.'),
}

const memoryStore = {
  ...listener,
  WRITE_DIR: system('Selects the directory where memory records are stored.'),
  OPENAI_EMBEDDING_MODEL: setting('Selects the OpenAI model used to produce memory embeddings.'),
  MEMORY_EMBEDDING_TIMEOUT_MS: system('Limits a single OpenAI embedding request, in milliseconds.'),
}

const queuedModel = {
  ...listener,
  QUEUE_DIR: system('Sets the job queue directory shared by the API and its worker.'),
  GPU_LOCK_PATH: system('Selects the lock file that serializes local workers using the GPU.'),
  LLM_MODEL: setting('Selects the model to load for local inference.'),
  LLM_QUANT: setting('Selects 4-bit, 8-bit or unquantized weights for local inference.', { options: ['4bit', '8bit', 'none'] }),
  LLM_MAX_MEMORY: system('Caps memory on the first GPU when loading the local model.'),
  LLM_REMOTE_ENABLED: flag('Routes inference through the remote Harness run endpoint and skips local model loading.', { encoding: 'flexible' }),
  LLM_REMOTE_URL: setting('Sets the full HTTP or HTTPS run endpoint used for remote inference.', { fallback: 'http://127.0.0.1:6000/api/run', requiredWhen: { key: 'LLM_REMOTE_ENABLED', value: 'true' } }),
  LLM_REMOTE_PROVIDER: setting('Selects the provider used for remote inference.', { requiredWhen: { key: 'LLM_REMOTE_ENABLED', value: 'true' } }),
  LLM_REMOTE_MODEL: setting('Selects the model used for remote inference.', { requiredWhen: { key: 'LLM_REMOTE_ENABLED', value: 'true' } }),
}

const postgres = {
  ENV_DIR: profileDirectory,
  ENV_USER: profileSelector,
  PGDATABASE: system('Names the database that createdb creates and Sqitch manages.'),
  PGHOST: system('Selects the PostgreSQL host or socket directory for database setup and migrations.'),
  PGPORT: system('Sets the PostgreSQL port for database setup and migrations.'),
  PGUSER: setting('Selects the PostgreSQL role used to create and migrate the database.'),
  PGPASSWORD: credential('Supplies the password for the PostgreSQL role.', 'The server requires a password and no other source such as .pgpass supplies it.'),
}

module.exports = {
  'db/analytics': { ...postgres },
  'db/kanban': { ...postgres },
  // The spawn launcher loads services/harness profiles before the worker's own profiles.
  'services/agent-spawn': {
    ...natsClient,
    ENV_USER: profileSelector,
    WRITE_DIR: system('This shipped filename is unused by the worker, which reads HARNESS_WRITE_DIR.'),
    HARNESS_WRITE_DIR: system('Locates session records and locks and helps select the NATS subject for this worker.'),
    HARNESS_ENV_DIR: system('Selects the Harness env directory reloaded by each detached CLI process.'),
  },
  'services/analytics': {
    ...listener,
    ...natsClient,
    DATABASE_URL: { ...system('Connects analytics to PostgreSQL and falls back to the local analytics database when unset.'), sensitive: true },
    HARNESS_WRITE_DIR: system('Locates Harness session data and helps identify the matching NATS subjects.'),
    COMPUTE_CONCURRENCY: system('Sets the number of analytics computations that can run concurrently.'),
  },
  'services/categorizer': { ...queuedModel },
  'services/chat': {
    ...listener,
    DATABASE_URL: { ...system('Supplies the required PostgreSQL connection string for Chat data.'), sensitive: true, required: true },
    HARNESS_WRITE_DIR: system('Selects the Harness state root used for Chat attachment storage.'),
    CHATGPT_CALLBACK_PORT: system('Sets the loopback port used for the OAuth sign-in callback.'),
    CHATGPT_STATE_DIR: system('Selects the directory for Chat login and queue state.'),
    CHATGPT_FILES_DIR: system('Sets the root directory available to Chat file tools.'),
    CHATGPT_ALLOWED_ORIGINS: system('Lists the allowed browser origins as comma-separated URLs.'),
    CHATGPT_COOKIE_SECURE: flag('Set to true to mark Chat cookies as secure.'),
    HARNESS_SPELLCHECK_URL: system('Sets the base URL for generation requests after Chat checks spelling locally. Leave empty to disable spellcheck.'),
    HARNESS_SPELLCHECK_TIMEOUT_MS: system('Limits the time Chat waits for spellcheck, in milliseconds.'),
  },
  'services/editor': {
    ...workspaceFiles,
    EDITOR_ROOTS: system('Defines named editor roots as a comma-separated list of name=path pairs.'),
  },
  'services/git': { ...workspaceFiles },
  'services/harness': {
    ...listener,
    ...natsClient,
    HARNESS_BASE_PATH: system('Sets the base directory for resolving relative workspace paths.'),
    HARNESS_WORKSPACE_PARENT: system('Sets the parent directory for newly created workspaces.'),
    HARNESS_WRITE_DIR: system('Sets the root for Harness session files and other local state.'),
    HARNESS_PUBLIC_URL: system('Sets the public Harness base URL used for callbacks and API requests.'),
    HARNESS_DISCOVERY_KEY: credential('Use the same random key of at least 32 characters on each trusted laptop to discover Harness peers on the LAN.', 'You want automatic LAN discovery.'),
    HARNESS_ANALYTICS_URL: system('Connects Harness to analytics for notifications and queries when set.'),
    HARNESS_CATEGORIZER_URL: system('Connects Harness to the categorizer for automatic naming when session naming is enabled.'),
    HARNESS_SPELLCHECK_URL: system('Sets the base URL for generation requests after Harness checks spelling locally. Leave empty to disable spellcheck.'),
    HARNESS_SPELLCHECK_TIMEOUT_MS: system('Limits how long Harness waits for spellcheck, in milliseconds.'),
    HARNESS_MEMORY_URL: system('Supplies the memory service endpoint used for summarizer memory writes and queued-message retrieval.'),
    HARNESS_MEMORY_SEARCH: flag('Enables memory retrieval for queued messages.', { encoding: 'numeric' }),
    HARNESS_MEMORY_TIMEOUT_MS: system('Limits how long Harness waits for queued-message memory retrieval, in milliseconds.'),
    HARNESS_MEMORY_MCP_URL: system('Supplies the memory MCP endpoint for runs allowed to create memories.'),
    HARNESS_MCP_URL: system('Supplies the built-in MCP endpoint for authenticated agent and workspace tools.'),
    HARNESS_DEVID_MCP_URL: system('Supplies the development ID endpoint for prefetch and for workspace tools exposed through the built-in MCP service.'),
    HARNESS_TERMINAL_URL: system('Sets the terminal API endpoint used to prepare a workspace terminal.'),
    HARNESS_ENV_DIR: system('Selects the env directory reloaded when Harness launches a detached child.'),
    HARNESS_BRIEFING_MODEL: setting('Selects the initial briefing model until a saved model setting overrides it.'),
    HARNESS_SUMMARIZER_MODEL: setting('Selects the initial summarization model until a saved model setting overrides it.'),
    HARNESS_SUMMARY_PROVIDER: setting('Selects the agent or a remote DeepSeek worker for source transcript summaries and memory extraction.', { fallback: 'agent', options: ['agent', 'runpod', 'self-hosted'] }),
    DEEPSEEK_QUEUE_DIR: system('Sets the absolute path shared with the RunPod controller. Defaults to ~/.harness/deepseek.'),
    DEEPSEEK_MODEL: setting('Selects the DeepSeek summary model used by the remote worker.'),
    DEEPSEEK_CONCURRENCY: setting('Limits concurrent summary requests to an integer from 32 to 64.', { fallback: '32' }),
    DEEPSEEK_URL: setting('Sets the self-hosted DeepSeek worker URL.', { requiredWhen: { key: 'HARNESS_SUMMARY_PROVIDER', value: 'self-hosted' } }),
    DEEPSEEK_TOKEN: credential('Authenticates requests to the self-hosted DeepSeek worker.', 'HARNESS_SUMMARY_PROVIDER is self-hosted.'),
    HARNESS_KANBAN_MODEL: setting('Selects the initial Kanban model until a saved model setting overrides it.'),
    HARNESS_CLAUDE_BIN: system('Overrides the Claude executable bundled with the agent SDK.'),
    HARNESS_CODEX_BIN: system('Overrides the Codex executable selected by Harness.'),
    HARNESS_GROK_BIN: system('Overrides the Grok executable selected by Harness.'),
    HARNESS_GOOGLE_BIN: system('Overrides the Antigravity CLI executable (agy) for Google.'),
    HARNESS_CODEX_REQUEST_TELEMETRY: flag('Enables Codex request telemetry for Harness runs.', { encoding: 'zero-disables', fallback: true }),
    HARNESS_CODEX_HOME: system('Selects the Codex configuration and login directory for Harness runs.'),
    HARNESS_CODEX_SYSTEM_PROMPT_FILE: system('Sets the Codex system prompt file. Relative paths start in HARNESS_WRITE_DIR (default ~/.harness).'),
    CODEX_HOME: system('Supplies the inherited Codex home for CLI login when HARNESS_CODEX_HOME is unset.'),
    HARNESS_CODEX_API_KEY: credential('Logs the Codex app server in with an explicit API key.', 'Codex runs use Harness API-key login in place of an existing CLI login.'),
    CURSOR_API_KEY: credential('Supplies an explicit API key for Cursor agents, model listing and SDK usage queries.', 'Cursor features are used and the SDK has no other usable credentials.'),
    CLAUDE_CONFIG_DIR: system('Selects the Claude configuration and login directory used by the provider and its quota reader.'),
    ANTHROPIC_API_KEY: credential('Passes an Anthropic API key to Claude agent runs.', 'Claude runs use direct Anthropic API-key authentication.'),
    ANTHROPIC_AUTH_TOKEN: credential('Passes a bearer token to the endpoint used by Claude agent runs.', 'The configured Claude endpoint uses bearer-token authentication.'),
    CLAUDE_CODE_OAUTH_TOKEN: credential('Passes an explicit Claude Code OAuth token to Claude agent runs.', 'Claude runs use an explicit OAuth token in place of a stored login.'),
    ANTHROPIC_BASE_URL: system('Overrides the Anthropic API base URL passed to Claude.'),
    CLAUDE_CODE_USE_BEDROCK: flag('Selects Amazon Bedrock for Claude runs and uses the provider’s AWS authentication.', { encoding: 'numeric' }),
    CLAUDE_CODE_USE_VERTEX: flag('Selects Google Vertex AI for Claude runs and uses the provider’s Google Cloud authentication.', { encoding: 'numeric' }),
    CLAUDE_CODE_USE_FOUNDRY: flag('Selects Microsoft Foundry for Claude runs and uses the provider’s Azure authentication.', { encoding: 'numeric' }),
    OPENAI_ADMIN_KEY: credential('Authorizes OpenAI organization cost and speech usage queries.', 'OpenAI organization usage reporting is used.'),
    OPENAI_ORG_ID: setting('Adds an optional organization ID to OpenAI usage requests.'),
    CURSOR_ADMIN_API_KEY: credential('Authorizes Cursor team spending queries.', 'Team spending is requested instead of the local agent usage fallback.'),
    ANTHROPIC_ADMIN_API_KEY: credential('Authorizes Anthropic organization cost queries.', 'Anthropic organization cost reporting is used.'),
    XAI_MANAGEMENT_API_KEY: credential('Authorizes xAI billing requests for the team selected by XAI_TEAM_ID.', { key: 'XAI_TEAM_ID' }),
    XAI_TEAM_ID: setting('Identifies the xAI team for billing queries.', { requiredWhen: { key: 'XAI_MANAGEMENT_API_KEY' } }),
    VOICE_USAGE_DIR: system('Selects the directory from which Harness reads local voice usage history.'),
    HARNESS_LOG_FILE: system('Identifies an existing Harness log capture so a detached child can avoid capturing it twice.'),
    HARNESS_LOCK_FILE: system('Identifies the lock file passed to a child that inherits a session lock.'),
    HARNESS_LOCK_CONTROL: system('Transfers the control endpoint for an inherited session lock.'),
    HARNESS_LOCK_STATUS: system('Transfers the status endpoint for an inherited session lock.'),
    HARNESS_MAINTENANCE_WORKER: system('Marks a maintenance worker so it uses a longer SQLite busy timeout.'),
  },
  'services/harness-mcp': {
    ...listener,
    HARNESS_URL: system('Sets the upstream Harness API URL for authenticated MCP tool calls.'),
    HARNESS_DEVID_MCP_URL: system('Sets the URL of the service that issues development IDs.'),
  },
  'services/kanban': {
    ENV_DIR: profileDirectory,
    ENV_USER: profileSelector,
    PORT: system('Sets the loopback TCP port for the Kanban API.'),
    DATABASE_URL: { ...system('Supplies the required PostgreSQL connection string for Kanban data.'), sensitive: true, required: true },
    ATTACHMENT_DIR: system('Selects the local storage directory for Kanban attachments.'),
    ATTACHMENT_MAX_BYTES: setting('Caps the size of one attachment upload, in bytes.'),
    KANBAN_CONFIG_PATH: system('Selects the integration configuration file by absolute path.'),
    LINEAR_TEAM_ID: setting('Supplies the default Linear team UUID when the plugin configuration does not specify a team.'),
    LINEAR_API_KEY: credential('Authenticates the Linear integration with a personal API key.', 'Linear sync is enabled with a valid team and neither an access token nor a plugin-configured key supplies authentication.'),
    LINEAR_ACCESS_TOKEN: credential('Authenticates the Linear integration with a bearer token that takes precedence over an API key.', 'Linear sync uses bearer authentication with a valid team and no token is supplied by the plugin configuration.'),
  },
  'services/kokoro': {
    ...listener,
    QUEUE_DIR: system('Sets the synthesis queue directory shared by the Kokoro API and its worker.'),
    GPU_LOCK_PATH: system('Selects the shared GPU lock file acquired for CUDA synthesis.'),
    KOKORO_DEVICE: setting('Selects CPU, CUDA or automatic device selection for synthesis.', { options: ['cpu', 'cuda', 'auto'] }),
    KOKORO_CPU_THREADS: system('Sets the number of CPU threads available to the synthesis worker.'),
    KOKORO_TIMEOUT_MS: system('Limits queue wait and synthesis time together, in milliseconds.'),
    KOKORO_STARTUP_TIMEOUT_MS: system('Limits worker startup and model loading time, in milliseconds.'),
    HF_HOME: system('Selects the Hugging Face cache directory used for model downloads.'),
  },
  'services/mcp-memory': {
    ...memoryStore,
    OPENAI_API_KEY: credential('Authenticates embedding requests when memories are written through MCP.', 'Memories written through MCP should receive OpenAI embeddings.'),
    MEMORY_SEARCH_TIMEOUT_MS: system('Sets the timeout in milliseconds in the shared memory configuration, which the MCP service loads without exposing search.'),
    MEMORY_SEARCH_BACKFILL_LIMIT: system('Sets the per-search backfill count in the shared memory configuration, which the MCP service loads without exposing search.'),
  },
  'services/mcpdevid': {
    ...listener,
    DB_FILE: system('Selects the SQLite database file for development IDs.'),
  },
  'services/memory': {
    ...memoryStore,
    OPENAI_API_KEY: credential('Authenticates OpenAI embedding requests for memory writes and semantic search.', 'Semantic search or embedding generation is used.'),
    MEMORY_SEARCH_TIMEOUT_MS: system('Limits each semantic memory search, in milliseconds.'),
    MEMORY_SEARCH_BACKFILL_LIMIT: system('Caps the number of stored memories that can receive missing embeddings during one search.'),
  },
  'services/nats': { ...listener },
  'services/notepad': {
    ...listener,
    WRITE_DIR: system('Selects the directory for notes and their display metadata.'),
  },
  'services/spellcheck': {
    ...queuedModel,
    LLM_REMOTE_ENABLED: flag('Calls the Harness run endpoint directly from the spellcheck API. Local inference uses the Python worker and file queue.', { encoding: 'flexible' }),
    MODEL_IDLE_SECONDS: system('Sets the idle time before unloading the local model, with zero unloading it after each batch.'),
    GENERATION_TIMEOUT_SECONDS: system('Caps the total time allowed for a generation request, in seconds.'),
    GENERATION_MAX_NEW_TOKENS: system('Caps the number of new tokens produced by a generation job.'),
    GENERATION_CONTEXT_TOKENS: system('Caps the local token context within the limits supported by the model and tokenizer.'),
  },
  'services/terminal': {
    ...workspaceFiles,
    HARNESS_WRITE_DIR: system('Sets the Harness state root for workspace metadata and terminal host state.'),
    HARNESS_CATEGORIZER_URL: system('Enables automatic terminal naming by supplying the categorizer URL.'),
    HARNESS_PUBLIC_URL: system('Sets the base URL the categorizer uses to send naming results back to the terminal service.'),
  },
  'services/voice': {
    ...listener,
    VOICE_ENABLED: flag('Set to true to enable dictation when an OpenAI API key is available.'),
    OPENAI_API_KEY: credential('Authenticates transcription requests and makes OpenAI available as a speech provider.', { key: 'VOICE_ENABLED', value: 'true' }),
    VOICE_TRANSCRIPTION_MODEL: setting('Selects the OpenAI model used for dictation.'),
    VOICE_REWRITE_URL: system('Sets the Harness speech rewrite endpoint, defaulting to http://127.0.0.1:6000/api/speech-rewrite.'),
    TTS_ENABLED: flag('Set to true to enable Kokoro and Piper. WaveNet also requires WAVENET_ENABLED.'),
    TTS_PROVIDER: setting('Selects the default speech provider when a request omits provider. OpenAI requires OPENAI_API_KEY.', { fallback: 'kokoro', options: ['kokoro', 'piper', 'wavenet', 'openai'] }),
    TTS_FALLBACKS: setting('Lists comma-separated providers to try in order if the default speech engine is not ready. Explicit requests stay on the named provider.', { fallback: 'piper' }),
    KOKORO_URL: system('Sets the Kokoro API URL for local speech synthesis.'),
    OPENAI_TTS_MODEL: setting('Selects the OpenAI speech model, using tts-1 when empty.'),
    OPENAI_TTS_VOICE: setting('Selects the default OpenAI voice, using alloy when empty.'),
    KOKORO_VOICE: setting('Selects the default voice requested from Kokoro.'),
    PIPER_PORT: system('Sets the loopback port used by the Piper launcher and the voice service.'),
    PIPER_VOICE: setting('Selects the Piper voice for model download, startup and fallback synthesis.'),
    TTS_TIMEOUT_MS: system('Limits the total time for a speech synthesis request, in milliseconds.'),
    WAVENET_ENABLED: flag('Set to true alongside TTS_ENABLED=true to enable Google WaveNet speech through the WaveNet service.'),
    WAVENET_URL: system('Sets the WaveNet service URL for cloud speech requests.'),
    WAVENET_TIMEOUT_MS: system('Limits calls to the WaveNet service in milliseconds, subject to the overall speech deadline.'),
    VOICE_CACHE_DIR: system('Sets the directory for cached speech audio.'),
    VOICE_USAGE_DIR: system('Sets the directory for recording dictation usage.'),
  },
  'services/wavenet': {
    ...listener,
    GOOGLE_APPLICATION_CREDENTIALS: {
      ...credential('Points Google Cloud Text-to-Speech at a credentials file on this machine.', 'WaveNet uses a credentials file instead of a Google Cloud login or attached service account.'),
      placeholder: '/path/to/credentials.json',
    },
    GOOGLE_CLOUD_PROJECT: setting('Identifies the Google Cloud project used by the Text-to-Speech SDK.'),
    GOOGLE_CLOUD_QUOTA_PROJECT: setting('Overrides the Google Cloud project charged for quota and billing.'),
    WAVENET_VOICE: setting('Selects the default Google WaveNet voice for synthesis.'),
    WAVENET_LANGUAGE_CODE: setting('Overrides the language code used for the default WaveNet voice.'),
    WAVENET_TIMEOUT_MS: system('Limits the time for catalog lookup and all synthesis chunks in one request, in milliseconds.'),
    WAVENET_MAX_CONCURRENCY: system('Caps the number of concurrent WaveNet requests before the service returns HTTP 503.'),
  },
  'ui/analytics': { ...listener },
  'ui/chat': {
    ...listener,
    API_TARGET: system('Sets the upstream Chat API URL for the Vite development proxy.'),
    EDITOR_API_TARGET: system('Sets the upstream editor API URL for the Vite development proxy.'),
    HARNESS_API_TARGET: system('Sets the upstream Harness API URL for the Vite development proxy.'),
    VOICE_API_TARGET: system('Sets the upstream voice API URL for the Vite development proxy.'),
  },
  'ui/harness': {
    ...listener,
    KANBAN_API_URL: system('Sets the upstream Kanban API URL for the Vite development and preview servers.'),
  },
}
