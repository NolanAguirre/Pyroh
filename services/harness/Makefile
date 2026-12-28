.PHONY: help install install.local start cli models models.refresh tool-stats index.rebuild

help: ## Show this help
	@printf '%s\n' '  help             Show this help'
	@printf '%s\n' '  install          Install Harness and shared spellcheck dependencies'
	@printf '%s\n' '  start            Run the Express API server and maintenance worker in the foreground'
	@printf '%s\n' '  up               Start supervised Harness processes'
	@printf '%s\n' '  down             Stop Harness processes and leave the supervisor running'
	@printf '%s\n' '  stop             Alias for down'
	@printf '%s\n' '  bounce           Restart supervised Harness processes and reload the environment'
	@printf '%s\n' '  cli              Run the harness CLI (ARGS="...")'
	@printf '%s\n' '  models           List available cursor models'
	@printf '%s\n' '  models.refresh   Query providers and rewrite src/agents/models.json'
	@printf '%s\n' '  tool-stats       Tool-call analytics (ARGS="...")'
	@printf '%s\n' '  index.rebuild    Rebuild the SQLite session index from session.json files'
	@printf '%s\n' '  typecheck        Check the TypeScript SDK, registry, and plugins'
	@printf '%s\n' '  sdk.build        Emit SDK, registry, and plugin TypeScript declarations'
	@printf '%s\n' '  Usage: optional billing credentials go in env-dir/$${ENV_USER:-$$USER}/, then restart.'
	@printf '%s\n' '  OPENAI_ADMIN_KEY reads organization costs and speech-to-text usage. OPENAI_ORG_ID is optional.'
	@printf '%s\n' '  CURSOR_ADMIN_API_KEY reads Cursor team spending. ANTHROPIC_ADMIN_API_KEY reads Claude organization costs.'
	@printf '%s\n' '  XAI_MANAGEMENT_API_KEY and XAI_TEAM_ID read xAI API billing; these are separate from Grok login.'
	@printf '%s\n' '  Usage reuses local OpenRouter, Venice, HEX and fal service keys when available.'
	@printf '%s\n' '  OPENROUTER_MANAGEMENT_KEY and VENICE_ADMIN_API_KEY enable account spending history.'
	@printf '%s\n' '  FAL_BILLING_KEY reads fal model usage. RUNPOD_API_KEY needs billing:read.'
	@printf '%s\n' '  LINEAR_BILLING_API_KEY enables Linear AI usage with a personal admin key and billing access.'
	@printf '%s\n' '  Subscription quota uses existing Codex/Claude login where supported. No browser credentials are read.'
	@printf '%s\n' '  VOICE_USAGE_DIR defaults to ~/.harness/voice-usage; set the same path in voice and harness if overriding.'
	@printf '%s\n' '  Do not create empty default credential files: env-dir values override inherited variables.'
	@printf '%s\n' '  HARNESS_DISCOVERY_KEY pairs laptops using the same random key (32+ characters, UDP 46060 and TCP 6060).'
	@printf '%s\n' '  Local forwards to Harness on port 6060 are discovered without a LAN key.'
	@printf '%s\n' '  Harness checks spelling locally. HARNESS_SPELLCHECK_URL defaults to http://127.0.0.1:6060/spellcheck for generation requests.'
	@printf '%s\n' '  fal MCP is selectable per session or through mcp_include with service fal; it is not always included.'
	@printf '%s\n' '  HARNESS_FAL_MCP_URL defaults to http://localhost:6022/mcp; set empty to disable or override for another host.'
	@printf '%s\n' '  fal tools discover models and schemas, generate images with a model argument, and retrieve progress/results.'
	@printf '%s\n' '  Maintenance recovers local JetStream inboxes, native spawn receipts, and lifecycle outboxes.'
	@printf '%s\n' '  HARNESS_SUMMARY_PROVIDER defaults to agent. Use runpod or self-hosted to send summary transcripts to DeepSeek.'
	@printf '%s\n' '  Self-hosted requires DEEPSEEK_URL (HTTPS or loopback) and DEEPSEEK_TOKEN. RunPod uses the local bridge.'
	@printf '%s\n' '  DEEPSEEK_QUEUE_DIR must be absolute if set (default ~/.harness/deepseek). Match the controller directory.'
	@printf '%s\n' '  DEEPSEEK_MODEL defaults to deepseek-ai/DeepSeek-V4.1-Flash-1214. DEEPSEEK_CONCURRENCY accepts 32 to 64 (default 32).'
	@printf '%s\n' '  HARNESS_NATS_MAX_BYTES defaults to 536870912; HARNESS_NATS_MAX_MESSAGES defaults to 100000.'
	@printf '%s\n' '  HARNESS_NATS_INBOX_BYTES defaults to 67108864 across local consumers; a quarter is reserved for completion.'
	@printf '%s\n' '  Existing stream limits must be reconciled explicitly before changing configured limits.'
	@printf '%s\n' '  Move chat copies a transcript, with tool calls and results, to a new chat on another provider or model.'
	@printf '%s\n' '  HARNESS_TRANSFER_MAX_CHARS defaults to 600000; longer transcripts have long entries shortened, tool output first.'
	@printf '%s\n' '  Vision mode repeats: per-member summaries, council agreement, one implementation step, status refresh.'
	@printf '%s\n' '  Its implementer and cycle count live in db/harness (make db.harness.deploy); members come from Council settings.'
	@printf '%s\n' '  HARNESS_VISION_IMPLEMENT_TIMEOUT_MS defaults to 21600000, the longest one Vision mode implementation step may run.'

.PHONY: up down stop bounce
up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ harness

install: install.local
	$(MAKE) -C ../../packages/spellcheck install

install.local:
	npm install

start: ## Start the Express API server and its maintenance worker
	@exec sh ./scripts/start

cli: ## Run the harness CLI (pass args via ARGS="...")
	./scripts/run-with-env-dir ./env-dir node bin/harness $(ARGS)

models: ## List available cursor models
	./scripts/run-with-env-dir ./env-dir node bin/harness models

models.refresh: ## Query providers and rewrite src/agents/models.json
	./scripts/run-with-env-dir ./env-dir node scripts/refresh-models.js

tool-stats: ## Tool-call analytics (ARGS="...")
	./scripts/run-with-env-dir ./env-dir node bin/harness tool-stats $(ARGS)

index.rebuild: ## Rebuild the SQLite session index from session.json files
	./scripts/run-with-env-dir ./env-dir node bin/harness reindex

.PHONY: typecheck sdk.build

typecheck: ## Check the TypeScript SDK, registry, and plugins
	npm run typecheck

sdk.build: ## Emit SDK, registry, and plugin TypeScript declarations
	npm run build:sdk
