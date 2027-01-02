# Fedora's default Python is newer than the supported ML wheels.
ifneq ($(wildcard /etc/fedora-release),)
export PYTHON ?= python3.12
endif

.PHONY: services.terminal.install services.terminal.build services.terminal.start services.terminal.stop-host services.terminal.host services.terminal.help services.editor.install services.editor.build services.editor.start services.editor.help services.git.install services.git.build services.git.start services.git.help
.PHONY: services.nats.start services.nats.help services.agent-spawn.install services.agent-spawn.build services.agent-spawn.start services.agent-spawn.help
.PHONY: infrastructure.nginx.https infrastructure.nginx.https.disable infrastructure.nginx.help

.PHONY: help install install.system install.js install.py start \
	services.harness.install services.harness.start services.harness.cli services.harness.models services.harness.models.refresh services.harness.tool-stats services.harness.index.rebuild \
	services.categorizer.install services.categorizer.install.js services.categorizer.install.python services.categorizer.install.model services.categorizer.start services.categorizer.consumer \
	services.analytics.install services.analytics.build services.analytics.start services.analytics.sync services.analytics.backfill \
	services.memory.install services.memory.build services.memory.start services.memory.help \
	services.notepad.install services.notepad.build services.notepad.start services.notepad.help \
	services.voice.install services.voice.build services.voice.start services.voice.help infrastructure.voice.reload infrastructure.voice.open-http \
	services.mcpdevid.install services.mcpdevid.build services.mcpdevid.start services.mcpdevid.import services.mcpdevid.reclaim services.mcpdevid.help \
	ui.harness.setup ui.harness.install ui.harness.dev ui.harness.bounce ui.harness.build ui.harness.lint ui.harness.preview \
	services.nginx.start services.nginx.reload services.nginx.status services.nginx.test services.nginx.render

stack_services := agent-spawn analytics categorizer chat editor file-watcher git harness harness-mcp hexapi kanban kokoro \
	mcp-memory mcpdevid memory nats nginx notepad openrouter relayllm spellcheck terminal voice wavenet
shared_control_services := $(filter-out relayllm,$(stack_services))
service_controls := $(addprefix services.,$(addsuffix .up,$(shared_control_services)) \
	$(addsuffix .down,$(shared_control_services)) $(addsuffix .stop,$(shared_control_services))) \
	services.nats.bounce services.nginx.bounce services.nginx.stop-local
.PHONY: $(service_controls)

.PHONY: services.agent-spawn.bounce
.PHONY: services.analytics.bounce
.PHONY: services.categorizer.bounce
.PHONY: services.chat.bounce
.PHONY: services.credentials.help services.credentials.install services.credentials.start services.credentials.bounce
.PHONY: db.credentials.help db.credentials.deploy infrastructure.credentials.help
.PHONY: services.editor.bounce
.PHONY: services.fal.help services.fal.install services.fal.start services.fal.bounce
.PHONY: release services.openrouter.help services.openrouter.install services.openrouter.build services.openrouter.release services.openrouter.start services.openrouter.bounce
.PHONY: services.scheduler.help services.scheduler.install services.scheduler.start services.scheduler.consumer services.scheduler.bounce
.PHONY: services.git.bounce
.PHONY: services.harness.bounce
.PHONY: services.kanban.bounce
.PHONY: services.mcpdevid.bounce
.PHONY: services.memory.bounce
.PHONY: services.notepad.bounce
.PHONY: services.spellcheck.bounce packages.spellcheck.install
.PHONY: services.terminal.bounce
.PHONY: services.venice.help services.venice.install services.venice.start services.venice.bounce
.PHONY: services.hexapi.help services.hexapi.install services.hexapi.start services.hexapi.bounce
.PHONY: services.relayllm.help services.relayllm.install services.relayllm.start
.PHONY: services.relayllm.up services.relayllm.down services.relayllm.stop services.relayllm.bounce
.PHONY: services.voice.bounce
.PHONY: ec2.deploy ec2.tunnel lan.tunnel

help: ## Show this help
	@printf '%s\n' '  services.<name>.up               Start the supervised primary and any registered consumer' \
		'  services.<name>.down             Stop both and leave the supervisor running' \
		'  services.<name>.stop             Same as services.<name>.down' \
		'  services.<name>.bounce           Restart only those processes under the running supervisor' \
		'  services.<name>.start            Run in the foreground and record UTC launch time in services/<name>/.start' \
		'  Service names                    $(stack_services)'
	@printf '%s\n' '  ec2.deploy                       Pull GitHub defaults and deploy Harness as the SSH user (HOST_REMOTE=enclave)'
	@printf '%s\n' '  ec2.tunnel                       Forward LOCAL_PORT=16060 to Harness for discovery (HOST_REMOTE=enclave)'
	@printf '%s\n' '                                   See deployment/ec2 --help for prerequisites and paths'
	@printf '%s\n' '  lan.tunnel HOST_REMOTE=user@host  Open Harness via SSH for local microphone access (LOCAL_PORT=6060)'
	@printf '%s\n' '  services.credentials.help       Show credential service configuration'
	@printf '%s\n' '  services.credentials.install    Install credential service dependencies'
	@printf '%s\n' '  services.credentials.start      Run the credential service in the foreground'
	@printf '%s\n' '  services.credentials.bounce     Restart only the supervised credential service'
	@printf '%s\n' '  db.credentials.help             Show credential database commands'
	@printf '%s\n' '  db.credentials.deploy           Create the local credentials database if absent and deploy Sqitch'
	@printf '%s\n' '  infrastructure.credentials.help Show key rotation and backup procedures'
	@printf '%s\n' '  services.fal.{help,install,start,bounce}  Generic FAL proxy on localhost:6022'
	@printf '%s\n' '  services.openrouter.{help,install,build,start,bounce}  OpenRouter API (requires OPENROUTER_API_KEY)'
	@printf '%s\n' '  services.venice.{help,install,start,bounce}  Venice API on localhost:6025 (requires VENICE_API_KEY)'
	@printf '%s\n' '  services.hexapi.{help,install,start,bounce}  HEX API on localhost:6026 (requires HEX_API_KEY)'
	@printf '%s\n' '  services.relayllm.help          Show RelayLLM commands and API key configuration'
	@printf '%s\n' '  services.relayllm.install       Install RelayLLM dependencies'
	@printf '%s\n' '  services.relayllm.start         Run RelayLLM on localhost:6027 (requires RELAYLLM_API_KEY)'
	@printf '%s\n' '  services.relayllm.up            Start RelayLLM under the running supervisor'
	@printf '%s\n' '  services.relayllm.down          Stop RelayLLM and keep the supervisor running'
	@printf '%s\n' '  services.relayllm.stop          Alias for services.relayllm.down'
	@printf '%s\n' '  services.relayllm.bounce        Restart supervised RelayLLM with its configured environment'
	@printf '%s\n' '  release / services.openrouter.release  Package OpenRouter locally under .release/'
	@printf '%s\n' '  services.scheduler.{help,install,start,consumer,bounce}  Scheduled programs and jobs API on port 6023'
	@printf '%s\n' '  services.file-watcher.{help,install,build,test,start,up,down,stop,bounce}  Private Unix socket service (Go 1.22+)'
	@printf '%s\n' '  services.qwen4.{help,install,install.python,install.quant,install.model,start,consumer,package,deploy}  Background text API on port 6021; local auto-start disabled'
	@printf '%s\n' '  infrastructure.qwen4.help        Remote qwen4 setup and packaging notes'
	@printf '%s\n' '  services.deepseek.help           Configure transcript processing and self-hosted vLLM'
	@printf '%s\n' '  infrastructure.runpod.deepseek-4.1.help    Show storage, credentials and cost controls'
	@printf '%s\n' '  infrastructure.runpod.deepseek-4.1.cache   Populate the model volume on a paid CPU pod'
	@printf '%s\n' '  infrastructure.runpod.deepseek-4.1.deploy  Drain the Harness queue on a paid GPU pod and terminate it'
	@printf '%s\n' '  services.harness-mcp.{help,install,build,start,up,down,stop,bounce}  Harness built-in MCP tools on port 6020'
	@printf '%s\n' '  services.epic.{help,install,up,down,stop,bounce}  Manage Harness and Harness MCP together for epic preparation and blocker review'
	@printf '%s\n' '  services.editor-upload.{help,install,build,start,up,down,stop,bounce}  Manage file tree uploads through the shared Editor service'
	@printf '%s\n' '  infrastructure.harness-mcp.{help,install,start,up,down,stop,bounce}  Manage Harness MCP'
	@printf '%s\n' '  services.agent-spawn.bounce      Restart supervised agent-spawn app processes; reread configured env'
	@printf '%s\n' '  services.analytics.bounce        Restart supervised analytics app processes; reread configured env'
	@printf '%s\n' '  services.categorizer.bounce      Restart supervised categorizer app processes; reread configured env'
	@printf '%s\n' '  services.chat.bounce          Restart supervised chat app processes; reread configured env'
	@printf '%s\n' '  services.editor.bounce           Restart supervised editor app processes; reread configured env'
	@printf '%s\n' '  services.git.bounce              Restart supervised git app processes; reread configured env'
	@printf '%s\n' '  services.harness.bounce          Restart supervised harness app processes; reread configured env'
	@printf '%s\n' '  services.kanban.bounce           Restart supervised kanban app processes; reread configured env'
	@printf '%s\n' '  services.mcp-memory.bounce       Restart supervised mcp-memory app processes; reread configured env'
	@printf '%s\n' '  services.mcpdevid.bounce         Restart supervised mcpdevid app processes; reread configured env'
	@printf '%s\n' '  services.memory.bounce           Restart supervised memory app processes; reread configured env'
	@printf '%s\n' '  services.notepad.bounce          Restart supervised notepad app processes; reread configured env'
	@printf '%s\n' '  services.spellcheck.bounce       Requires supervision. Spellcheck has no local scan entry.'
	@printf '%s\n' '  services.terminal.bounce         Restart supervised terminal app processes; reread configured env'
	@printf '%s\n' '  services.voice.bounce            Restart supervised voice app processes; reread configured env'
	@printf '%s\n' '  help                             Show this help'
	@printf '%s\n' '  services.chat.install          Install chat service dependencies'
	@printf '%s\n' '  services.chat.build            Run the chat service build if configured'
	@printf '%s\n' '  services.chat.start            Start the chat API in the foreground'
	@printf '%s\n' '  services.chat.help             Show chat service commands'
	@printf '%s\n' '  ui.chat.install                Install chat UI dependencies'
	@printf '%s\n' '  ui.chat.build                  Build the chat UI'
	@printf '%s\n' '  ui.chat.start                  Start the chat UI in the foreground'
	@printf '%s\n' '  ui.chat.bounce                 Restart only the supervised chat UI'
	@printf '%s\n' '  ui.chat.help                   Show chat UI commands'
	@printf '%s\n' '  db.chat.init                   Create the chat PostgreSQL database'
	@printf '%s\n' '  db.chat.deploy                 Deploy pending chat Sqitch changes'
	@printf '%s\n' '  db.chat.status                   Show chat Sqitch status'
	@printf '%s\n' '  db.chat.verify                   Run empty chat Sqitch verification scripts'
	@printf '%s\n' '  db.chat.revert                   Refuse reversion of chat migrations'
	@printf '%s\n' '  infrastructure.chat.help         Show chat routing commands'
	@printf '%s\n' '  db.chat.help                   Show chat database commands'
	@printf '%s\n' '  infrastructure.chat.reload    Reload nginx with chat routing'
	@printf '%s\n' '  ui.analytics.install             Install analytics UI dependencies'
	@printf '%s\n' '  ui.analytics.start               Start the analytics UI in the foreground'
	@printf '%s\n' '  ui.analytics.bounce              Restart only the supervised analytics UI'
	@printf '%s\n' '  ui.analytics.build               Build the analytics UI'
	@printf '%s\n' '  services.nats.start              Start NATS with JetStream'
	@printf '%s\n' '  services.nats.help               Show NATS service commands'
	@printf '%s\n' '  services.agent-spawn.install     Install agent spawn worker dependencies'
	@printf '%s\n' '  services.agent-spawn.build       Run the agent spawn worker build if configured'
	@printf '%s\n' '  services.agent-spawn.start       Start the NATS agent spawn worker'
	@printf '%s\n' '  services.agent-spawn.help        Show agent spawn worker commands'
	@printf '%s\n' '  services.harness.install         Install harness service deps'
	@printf '%s\n' '  services.harness.start           Start the harness API server'
	@printf '%s\n' '  services.harness.cli             Run the harness CLI (ARGS="...")'
	@printf '%s\n' '  services.harness.models          List cursor models'
	@printf '%s\n' '  services.harness.models.refresh  Refresh provider model lists (src/agents/models.json)'
	@printf '%s\n' '  services.harness.tool-stats      Harness tool-call analytics (ARGS="...")'
	@printf '%s\n' '  services.harness.index.rebuild   Rebuild the harness SQLite session index'
	@printf '%s\n' '  packages.spellcheck.install      Install shared spellcheck dependencies for Harness and Chat'
	@printf '%s\n' '  services.spellcheck.install      Install Node dependencies and the self-hosted worker when enabled'
	@printf '%s\n' '  services.spellcheck.install.js   Install spellcheck node dependencies'
	@printf '%s\n' '  services.spellcheck.install.python Install Python dependencies in self-hosted mode only'
	@printf '%s\n' '  services.spellcheck.install.model Prefetch spellcheck weights in self-hosted mode only'
	@printf '%s\n' '  services.spellcheck.build        Run the spellcheck build if configured'
	@printf '%s\n' '  services.spellcheck.start        Start the spellcheck HTTP service'
	@printf '%s\n' '  services.spellcheck.consumer     Run the GPU queue consumer in self-hosted mode only'
	@printf '%s\n' '  services.spellcheck.package      Package spellcheck API and consumer releases'
	@printf '%s\n' '  services.spellcheck.deploy       Deploy spellcheck to workstation (REMOTE_TARGET override supported)'
	@printf '%s\n' '  services.spellcheck.help         Show spellcheck service commands'
	@printf '%s\n' '  services.categorizer.install     Install categorizer node deps and python venv'
	@printf '%s\n' '  services.categorizer.install.js  Install categorizer node deps only'
	@printf '%s\n' '  services.categorizer.install.python Create the categorizer venv and install its python deps'
	@printf '%s\n' '  services.categorizer.install.model Prefetch the categorizer model weights'
	@printf '%s\n' '  services.categorizer.start       Start the categorizer HTTP service'
	@printf '%s\n' '  services.categorizer.consumer    Run the categorizer GPU queue consumer'
	@printf '%s\n' '  services.analytics.install       Install analytics service deps'
	@printf '%s\n' '  services.analytics.build         analytics: Run the configured build'
	@printf '%s\n' '  services.analytics.start         Start the analytics service in the foreground'
	@printf '%s\n' '  services.analytics.sync          Rescan sessions and compute stale metrics (SESSION=<id> optional)'
	@printf '%s\n' '  services.analytics.backfill      Recompute stale results for a metric (METRIC=<name>, FORCE=1 for all)'
	@printf '%s\n' '  services.mcp-memory.install      mcp-memory: Install dependencies'
	@printf '%s\n' '  services.mcp-memory.build        mcp-memory: Run the configured build'
	@printf '%s\n' '  services.mcp-memory.start        Run memory extraction and session-gated direct saves'
	@printf '%s\n' '  services.mcp-memory.help         Show memory MCP commands and configuration'
	@printf '%s\n' '  services.memory.install          memory: Install dependencies'
	@printf '%s\n' '  services.memory.build            memory: Run the configured build'
	@printf '%s\n' '  services.memory.start            memory: Start the foreground memory CRUD API'
	@printf '%s\n' '  services.memory.help             memory: Show service help'
	@printf '%s\n' '  services.notepad.install         notepad: Install dependencies'
	@printf '%s\n' '  services.notepad.build           notepad: Run the configured build'
	@printf '%s\n' '  services.notepad.start           notepad: Start the foreground notepad API'
	@printf '%s\n' '  services.notepad.help            notepad: Show service help'
	@printf '%s\n' '  services.kokoro.help              Kokoro setup, CPU/CUDA options, model download and startup'
	@printf '%s\n' '  services.wavenet.help             WaveNet credentials, cloud speech setup and startup'
	@printf '%s\n' '  services.wavenet.install          Install WaveNet service dependencies'
	@printf '%s\n' '  services.wavenet.start            Start the WaveNet API in the foreground'
	@printf '%s\n' '  services.wavenet.bounce           Restart the supervised WaveNet API; reread configured env'
	@printf '%s\n' '  services.voice.install           Install voice service dependencies'
	@printf '%s\n' '  services.voice.build             Run the voice service build if configured'
	@printf '%s\n' '  services.voice.start             Start the voice transcription API'
	@printf '%s\n' '  services.voice.help              Show voice service commands'
	@printf '%s\n' '  infrastructure.voice.reload      Reload nginx with voice routing'
	@printf '%s\n' '  infrastructure.voice.open-http   On the client, run make infrastructure.voice.open-http URL=http://host:6060/harness/ [CHROME_BIN=/path/to/chrome]'
	@printf '%s\n' '                                   Only trust a known origin on a trusted network. HTTP traffic is unencrypted.'
	@printf '%s\n' '  services.mcpdevid.install        mcpdevid: Install dependencies'
	@printf '%s\n' '  services.mcpdevid.build          mcpdevid: Run the configured build'
	@printf '%s\n' '  services.mcpdevid.start          mcpdevid: Start the dev id MCP server'
	@printf '%s\n' '  services.mcpdevid.import         mcpdevid: Import dev ids from repos (REPOS="~/a ~/b")'
	@printf '%s\n' '  services.mcpdevid.reclaim        mcpdevid: Free unused prefetched ids older than 24h (REPOS="~/a ~/b")'
	@printf '%s\n' '  services.mcpdevid.help           mcpdevid: Show service help'
	@printf '%s\n' '  ui.harness.setup                 Set up the harness UI component-library checkout'
	@printf '%s\n' '  ui.harness.install               Install harness UI deps'
	@printf '%s\n' '  ui.harness.dev                   Start the harness UI dev server'
	@printf '%s\n' '  ui.harness.bounce                Restart only the supervised harness UI dev server'
	@printf '%s\n' '  ui.harness.build                 Build the harness UI'
	@printf '%s\n' '  ui.harness.lint                  Lint the harness UI'
	@printf '%s\n' '  ui.harness.preview               Preview the harness UI build'
	@printf '%s\n' '  services.nginx.start             Start nginx in front of the harness stack'
	@printf '%s\n' '  services.nginx.stop              Bring down supervised nginx and keep the stack running'
	@printf '%s\n' '  services.nginx.stop-local        Gracefully shut down a standalone nginx process'
	@printf '%s\n' '  services.nginx.reload            Reload the nginx config'
	@printf '%s\n' '  infrastructure.nginx.https       Set up trusted local HTTPS (HTTPS_PORT=6443; no reload)'
	@printf '%s\n' '  infrastructure.nginx.https.disable Remove generated HTTPS listener (no reload)'
	@printf '%s\n' '  infrastructure.nginx.help        Show HTTPS prerequisites, trust and setup commands'
	@printf '%s\n' '  services.nginx.status            Show whether nginx is running'
	@printf '%s\n' '  services.nginx.test              Validate the nginx config'
	@printf '%s\n' '  services.nginx.render            Render machines.json into nginx machine routing'
	@printf '%s\n' '  services.terminal.install        terminal: Install dependencies'
	@printf '%s\n' '  services.terminal.build          terminal: Run the configured build'
	@printf '%s\n' '  services.terminal.start          terminal: Start the foreground API server'
	@printf '%s\n' '  services.terminal.stop-host      terminal: Stop the pty host (kills all shells)'
	@printf '%s\n' '  services.terminal.host           terminal: Run the pty host in the foreground for debugging'
	@printf '%s\n' '  services.terminal.help           terminal: Show service help'
	@printf '%s\n' '  services.editor.install          editor: Install dependencies'
	@printf '%s\n' '  services.editor.build            editor: Run the configured build'
	@printf '%s\n' '  services.editor.start            editor: Start the foreground API server'
	@printf '%s\n' '  services.editor.help             editor: Show service help'
	@printf '%s\n' '  services.git.install             git: Install dependencies'
	@printf '%s\n' '  services.git.build               git: Run the configured build'
	@printf '%s\n' '  services.git.start               git: Start the foreground API server'
	@printf '%s\n' '  services.git.help                git: Show service help'
	@printf '%s\n' '  install                          Install all services and UIs, including python venvs'
	@printf '%s\n' '  install.system                   Install Ubuntu/Fedora/Amazon Linux/macOS system deps (ARGS="--start-postgres" optional)'
	@printf '%s\n' '  Fresh Fedora                     sh scripts/install-system-deps --setup-local && make start'
	@printf '%s\n' '  Fedora VM test                   scripts/test-fedora-vm (Apple Silicon Mac with Homebrew QEMU)'
	@printf '%s\n' '  install.js                       Install only JS packages across all services and UIs'
	@printf '%s\n' '  install.py                       Install python venvs for the GPU services'
	@printf '%s\n' '  start                            Supervise the harness stack; Ctrl+C closes the terminal host and shells'
	@printf '%s\n' '  up / down                        Start or stop services under a running supervisor (SERVICE=all by default)'
	@printf '%s\n' '                                   Select services.<name>.start, services.categorizer.consumer, ui.harness.dev, or ui.analytics.start'
	@printf '%s\n' '  stop                             Stop the supervisor and terminal host; wait up to 45 seconds'
	@printf '%s\n' '  infrastructure.local-stack.help  Show supervision commands, requirements, and log paths'
	@printf '%s\n' '  db.analytics.init                Create the analytics database'
	@printf '%s\n' '  db.analytics.render              Render analytics Sqitch config using env-dir'
	@printf '%s\n' '  db.analytics.deploy              Deploy pending analytics Sqitch changes'
	@printf '%s\n' '  db.analytics.status              Show analytics Sqitch status'
	@printf '%s\n' '  db.analytics.verify              Run analytics Sqitch verify scripts'
	@printf '%s\n' '  db.analytics.revert              Refuse revert (forward-only)'

ec2.deploy ec2.tunnel:
	@exec sh deployment/ec2 $(patsubst ec2.%,%,$@)

lan.tunnel:
	@exec sh deployment/ec2 tunnel "$${HOST_REMOTE:?Set HOST_REMOTE=user@host}" "$${LOCAL_PORT:-6060}"

services.agent-spawn.bounce: ## Restart supervised agent-spawn app processes; reread configured env
	$(MAKE) -C services/agent-spawn bounce

services.analytics.bounce: ## Restart supervised analytics app processes; reread configured env
	$(MAKE) -C services/analytics bounce

services.categorizer.bounce: ## Restart supervised categorizer app processes; reread configured env
	$(MAKE) -C services/categorizer bounce

services.chat.bounce: ## Restart supervised chat app processes; reread configured env
	$(MAKE) -C services/chat bounce

services.editor.bounce: ## Restart supervised editor app processes; reread configured env
	$(MAKE) -C services/editor bounce

services.credentials.help:
	$(MAKE) -C services/credentials help

services.credentials.install:
	$(MAKE) -C services/credentials install

services.credentials.start:
	$(MAKE) -C services/credentials start

services.credentials.bounce:
	$(MAKE) -C services/credentials bounce

db.credentials.help:
	$(MAKE) -C db/credentials help

db.credentials.deploy:
	$(MAKE) -C db/credentials deploy

infrastructure.credentials.help:
	$(MAKE) -C infrastructure/credentials help

services.fal.help services.fal.install services.fal.start services.fal.bounce:
	$(MAKE) -C services/fal $(patsubst services.fal.%,%,$@)

release: services.openrouter.release

services.openrouter.help services.openrouter.install services.openrouter.build services.openrouter.release services.openrouter.start services.openrouter.bounce:
	$(MAKE) -C services/openrouter $(patsubst services.openrouter.%,%,$@)

services.venice.help services.venice.install services.venice.start services.venice.bounce:
	$(MAKE) -C services/venice $(patsubst services.venice.%,%,$@)

services.hexapi.help services.hexapi.install services.hexapi.start services.hexapi.bounce:
	$(MAKE) -C services/hexapi $(patsubst services.hexapi.%,%,$@)

services.relayllm.help:
	$(MAKE) -C services/relayllm help

services.relayllm.install:
	$(MAKE) -C services/relayllm install

services.relayllm.start:
	$(MAKE) -C services/relayllm start

services.relayllm.up:
	$(MAKE) -C services/relayllm up

services.relayllm.down:
	$(MAKE) -C services/relayllm down

services.relayllm.stop:
	$(MAKE) -C services/relayllm stop

services.relayllm.bounce:
	$(MAKE) -C services/relayllm bounce

services.scheduler.help services.scheduler.install services.scheduler.start services.scheduler.consumer services.scheduler.bounce:
	$(MAKE) -C services/scheduler $(patsubst services.scheduler.%,%,$@)

file_watcher_targets := $(addprefix services.file-watcher.,help install build test start bounce)
.PHONY: $(file_watcher_targets)
$(file_watcher_targets):
	$(MAKE) -C services/file-watcher $(patsubst services.file-watcher.%,%,$@)

services.git.bounce: ## Restart supervised git app processes; reread configured env
	$(MAKE) -C services/git bounce

services.harness.bounce: ## Restart supervised harness app processes; reread configured env
	$(MAKE) -C services/harness bounce

services.kanban.bounce: ## Restart supervised kanban app processes; reread configured env
	$(MAKE) -C services/kanban bounce

services.mcpdevid.bounce: ## Restart supervised mcpdevid app processes; reread configured env
	$(MAKE) -C services/mcpdevid bounce

services.memory.bounce: ## Restart supervised memory app processes; reread configured env
	$(MAKE) -C services/memory bounce

services.notepad.bounce: ## Restart supervised notepad app processes; reread configured env
	$(MAKE) -C services/notepad bounce

services.spellcheck.bounce: ## Restart supervised spellcheck app processes; reread configured env
	$(MAKE) -C services/spellcheck bounce

services.terminal.bounce: ## Restart supervised terminal app processes; reread configured env
	$(MAKE) -C services/terminal bounce

services.voice.bounce: ## Restart supervised voice app processes; reread configured env
	$(MAKE) -C services/voice bounce

services.nats.start: ## Start NATS with JetStream
	$(MAKE) -C services/nats start

services.nats.help: ## Show NATS service commands
	$(MAKE) -C services/nats help

services.agent-spawn.install: ## Install agent spawn worker dependencies
	$(MAKE) -C services/agent-spawn install

services.agent-spawn.build: ## Run the agent spawn worker build if configured
	$(MAKE) -C services/agent-spawn build

services.agent-spawn.start: ## Start the NATS agent spawn worker
	$(MAKE) -C services/agent-spawn start

services.agent-spawn.help: ## Show agent spawn worker commands
	$(MAKE) -C services/agent-spawn help

packages.spellcheck.install:
	$(MAKE) -C packages/spellcheck install

services.harness.install: packages.spellcheck.install
	$(MAKE) -C services/harness install.local

services.harness.start: ## Start the harness API server
	$(MAKE) -C services/harness start

services.harness.cli: ## Run the harness CLI (ARGS="...")
	$(MAKE) -C services/harness cli ARGS="$(ARGS)"

services.harness.models: ## List cursor models
	$(MAKE) -C services/harness models

services.harness.models.refresh: ## Refresh provider model lists (src/agents/models.json)
	$(MAKE) -C services/harness models.refresh

services.harness.tool-stats: ## Harness tool-call analytics (ARGS="...")
	$(MAKE) -C services/harness tool-stats ARGS="$(ARGS)"

services.harness.index.rebuild: ## Rebuild the harness SQLite session index
	$(MAKE) -C services/harness index.rebuild

.PHONY: services.spellcheck.install services.spellcheck.install.js services.spellcheck.install.python services.spellcheck.install.model services.spellcheck.build services.spellcheck.start services.spellcheck.consumer services.spellcheck.package services.spellcheck.deploy services.spellcheck.help

services.spellcheck.install: ## Install Node dependencies and the self-hosted worker when enabled
	$(MAKE) -C services/spellcheck install

services.spellcheck.install.js: ## Install spellcheck node dependencies
	$(MAKE) -C services/spellcheck install.js

services.spellcheck.install.python: ## Install Python dependencies in self-hosted mode only
	$(MAKE) -C services/spellcheck install.python

services.spellcheck.install.model: ## Prefetch spellcheck weights in self-hosted mode only
	$(MAKE) -C services/spellcheck install.model

services.spellcheck.build: ## Run the spellcheck build if configured
	$(MAKE) -C services/spellcheck build

services.spellcheck.start: ## Start the spellcheck HTTP service
	$(MAKE) -C services/spellcheck start

services.spellcheck.consumer: ## Run the GPU queue consumer in self-hosted mode only
	$(MAKE) -C services/spellcheck consumer

services.spellcheck.package: ## Package spellcheck API and consumer releases
	$(MAKE) -C services/spellcheck package

services.spellcheck.deploy: ## Deploy spellcheck to workstation (REMOTE_TARGET override supported)
	$(MAKE) -C services/spellcheck deploy

services.spellcheck.help: ## Show spellcheck service commands
	$(MAKE) -C services/spellcheck help

services.categorizer.install: ## Install categorizer node deps and python venv
	$(MAKE) -C services/categorizer install

services.categorizer.install.js: ## Install categorizer node deps only
	$(MAKE) -C services/categorizer install.js

services.categorizer.install.python: ## Create the categorizer venv and install its python deps
	$(MAKE) -C services/categorizer install.python

services.categorizer.install.model: ## Prefetch the categorizer model weights
	$(MAKE) -C services/categorizer install.model

services.categorizer.start: ## Start the categorizer HTTP service
	$(MAKE) -C services/categorizer start

services.categorizer.consumer: ## Run the categorizer GPU queue consumer
	$(MAKE) -C services/categorizer consumer

services.analytics.install: ## Install analytics service deps
	$(MAKE) -C services/analytics install

services.analytics.build: ## analytics: Run the configured build
	$(MAKE) -C services/analytics build

services.analytics.start: ## Start the analytics service in the foreground
	$(MAKE) -C services/analytics start

services.analytics.sync: ## Rescan sessions and compute stale metrics (SESSION=<id> optional)
	$(MAKE) -C services/analytics sync SESSION="$(SESSION)"

services.analytics.backfill: ## Recompute stale results for a metric (METRIC=<name>, FORCE=1 for all)
	$(MAKE) -C services/analytics backfill METRIC="$(METRIC)" FORCE="$(FORCE)"

mcp_memory_targets := $(addprefix services.mcp-memory.,help install build start bounce)
.PHONY: $(mcp_memory_targets)
$(mcp_memory_targets):
	$(MAKE) -C services/mcp-memory $(patsubst services.mcp-memory.%,%,$@)

editor_upload_targets := $(addprefix services.editor-upload.,help install build start up down stop bounce)
.PHONY: $(editor_upload_targets)
$(editor_upload_targets):
	$(MAKE) -C services/editor-upload $(patsubst services.editor-upload.%,%,$@)

epic_targets := $(addprefix services.epic.,help install up down stop bounce)
.PHONY: $(epic_targets)
$(epic_targets):
	$(MAKE) -C services/epic $(patsubst services.epic.%,%,$@)

.PHONY: services.harness-mcp.help services.harness-mcp.install services.harness-mcp.build services.harness-mcp.start services.harness-mcp.bounce
services.harness-mcp.help services.harness-mcp.install services.harness-mcp.build services.harness-mcp.start services.harness-mcp.bounce:
	$(MAKE) -C services/harness-mcp $(patsubst services.harness-mcp.%,%,$@)

.PHONY: infrastructure.harness-mcp.help infrastructure.harness-mcp.install infrastructure.harness-mcp.start infrastructure.harness-mcp.up infrastructure.harness-mcp.down infrastructure.harness-mcp.stop infrastructure.harness-mcp.bounce
infrastructure.harness-mcp.help infrastructure.harness-mcp.install infrastructure.harness-mcp.start infrastructure.harness-mcp.up infrastructure.harness-mcp.down infrastructure.harness-mcp.stop infrastructure.harness-mcp.bounce:
	$(MAKE) -C infrastructure/harness-mcp $(patsubst infrastructure.harness-mcp.%,%,$@)

services.memory.install: ## memory: Install dependencies
	$(MAKE) -C services/memory install

services.memory.build: ## memory: Run the configured build
	$(MAKE) -C services/memory build

services.memory.start: ## memory: Start the foreground memory CRUD API
	$(MAKE) -C services/memory start

services.memory.help: ## memory: Show service help
	$(MAKE) -C services/memory help

services.notepad.install: ## notepad: Install dependencies
	$(MAKE) -C services/notepad install

services.notepad.build: ## notepad: Run the configured build
	$(MAKE) -C services/notepad build

services.notepad.start: ## notepad: Start the foreground notepad API
	$(MAKE) -C services/notepad start

services.notepad.help: ## notepad: Show service help
	$(MAKE) -C services/notepad help

services.voice.install: ## Install voice service dependencies
	$(MAKE) -C services/voice install

services.voice.build: ## Run the voice service build if configured
	$(MAKE) -C services/voice build

services.voice.start: ## Start the voice transcription API
	$(MAKE) -C services/voice start

services.voice.help: ## Show voice service commands
	$(MAKE) -C services/voice help

infrastructure.voice.reload: ## Reload nginx with voice routing
	$(MAKE) -C infrastructure/voice reload

ifneq ($(filter infrastructure.voice.open-http,$(MAKECMDGOALS)),)
override URL := $(value URL)
override CHROME_BIN := $(value CHROME_BIN)
export URL CHROME_BIN
endif

infrastructure.voice.open-http: ## Open HTTP voice in a dedicated client browser profile
	$(MAKE) -C infrastructure/voice open-http

services.mcpdevid.install: ## mcpdevid: Install dependencies
	$(MAKE) -C services/mcpdevid install

services.mcpdevid.build: ## mcpdevid: Run the configured build
	$(MAKE) -C services/mcpdevid build

services.mcpdevid.start: ## mcpdevid: Start the dev id MCP server
	$(MAKE) -C services/mcpdevid start

services.mcpdevid.import: ## mcpdevid: Import dev ids from repos (REPOS="~/a ~/b")
	$(MAKE) -C services/mcpdevid import REPOS="$(REPOS)"

services.mcpdevid.reclaim: ## mcpdevid: Free unused prefetched ids older than 24h (REPOS="~/a ~/b")
	$(MAKE) -C services/mcpdevid reclaim REPOS="$(REPOS)"

services.mcpdevid.help: ## mcpdevid: Show service help
	$(MAKE) -C services/mcpdevid help

ui.harness.setup: ## Set up the harness UI component-library checkout
	$(MAKE) -C ui/harness setup

ui.harness.install: ## Install harness UI deps
	$(MAKE) -C ui/harness install

ui.harness.dev: ## Start the harness UI dev server
	$(MAKE) -C ui/harness dev

ui.harness.bounce:
	$(MAKE) -C ui/harness bounce

ui.harness.build: ## Build the harness UI
	$(MAKE) -C ui/harness build

ui.harness.lint: ## Lint the harness UI
	$(MAKE) -C ui/harness lint

ui.harness.preview: ## Preview the harness UI build
	$(MAKE) -C ui/harness preview

.PHONY: ui.analytics.install ui.analytics.start ui.analytics.bounce ui.analytics.build

ui.analytics.install: ## Install analytics UI dependencies
	$(MAKE) -C ui/analytics install

ui.analytics.start: ## Start the analytics UI in the foreground
	$(MAKE) -C ui/analytics start

ui.analytics.bounce:
	$(MAKE) -C ui/analytics bounce

ui.analytics.build: ## Build the analytics UI
	$(MAKE) -C ui/analytics build

services.nginx.start: ## Start nginx in front of the harness stack
	$(MAKE) -C services/nginx start

infrastructure.nginx.https: ## Generate local HTTPS certificates and nginx settings
	$(MAKE) -C infrastructure/nginx https

infrastructure.nginx.https.disable: ## Remove generated HTTPS settings without reloading nginx
	$(MAKE) -C infrastructure/nginx https.disable

infrastructure.nginx.help: ## Show local HTTPS setup help
	$(MAKE) -C infrastructure/nginx help

$(service_controls):
	$(MAKE) -C services/$(word 2,$(subst ., ,$@)) $(lastword $(subst ., ,$@))

services.nginx.reload: ## Reload the nginx config
	$(MAKE) -C services/nginx reload

services.nginx.status: ## Show whether nginx is running
	$(MAKE) -C services/nginx status

services.nginx.test: ## Validate the nginx config
	$(MAKE) -C services/nginx test

services.nginx.render: ## Render machines.json into nginx machine routing
	$(MAKE) -C services/nginx render

services.terminal.install: ## terminal: Install dependencies
	$(MAKE) -C services/terminal install

services.terminal.build: ## terminal: Run the configured build
	$(MAKE) -C services/terminal build

services.terminal.start: ## terminal: Start the foreground API server
	$(MAKE) -C services/terminal start

services.terminal.stop-host: ## terminal: Stop the pty host (kills all shells)
	$(MAKE) -C services/terminal stop-host

services.terminal.host: ## terminal: Run the pty host in the foreground for debugging
	$(MAKE) -C services/terminal host

services.terminal.help: ## terminal: Show service help
	$(MAKE) -C services/terminal help

services.editor.install: ## editor: Install dependencies
	$(MAKE) -C services/editor install

services.editor.build: ## editor: Run the configured build
	$(MAKE) -C services/editor build

services.editor.start: ## editor: Start the foreground API server
	$(MAKE) -C services/editor start

services.editor.help: ## editor: Show service help
	$(MAKE) -C services/editor help

services.git.install: ## git: Install dependencies
	$(MAKE) -C services/git install

services.git.build: ## git: Run the configured build
	$(MAKE) -C services/git build

services.git.start: ## git: Start the foreground API server
	$(MAKE) -C services/git start

services.git.help: ## git: Show service help
	$(MAKE) -C services/git help

install.system: ## Install Ubuntu/Fedora/Amazon Linux/macOS system dependencies
	sh scripts/install-system-deps $(ARGS)

install: services.harness.install services.chat.install ## Install all services and UIs, including python venvs
	$(MAKE) services.voice.install
	$(MAKE) services.wavenet.install
	$(MAKE) services.kokoro.install
	$(MAKE) -C infrastructure/voice piper-install
	$(MAKE) services.agent-spawn.install
	$(MAKE) services.terminal.install
	$(MAKE) services.editor.install
	$(MAKE) services.git.install
	$(MAKE) services.kanban.install
	$(MAKE) services.categorizer.install
	$(MAKE) services.analytics.install
	$(MAKE) services.mcp-memory.install
	$(MAKE) services.memory.install
	$(MAKE) services.notepad.install
	$(MAKE) services.credentials.install
	$(MAKE) services.fal.install
	$(MAKE) services.openrouter.install
	$(MAKE) services.venice.install
	$(MAKE) services.hexapi.install
	$(MAKE) services.relayllm.install
	$(MAKE) services.scheduler.install
	$(MAKE) services.file-watcher.install
	$(MAKE) services.mcpdevid.install
	$(MAKE) services.harness-mcp.install
	$(MAKE) ui.harness.install
	$(MAKE) ui.analytics.install
	$(MAKE) ui.chat.install

install.js: services.harness.install services.chat.install ## Install only JS packages across all services and UIs
	$(MAKE) services.kokoro.install.js
	$(MAKE) services.voice.install
	$(MAKE) services.wavenet.install
	$(MAKE) services.agent-spawn.install
	$(MAKE) services.terminal.install
	$(MAKE) services.editor.install
	$(MAKE) services.git.install
	$(MAKE) services.kanban.install
	$(MAKE) services.categorizer.install.js
	$(MAKE) services.analytics.install
	$(MAKE) services.mcp-memory.install
	$(MAKE) services.memory.install
	$(MAKE) services.notepad.install
	$(MAKE) services.credentials.install
	$(MAKE) services.fal.install
	$(MAKE) services.openrouter.install
	$(MAKE) services.venice.install
	$(MAKE) services.hexapi.install
	$(MAKE) services.relayllm.install
	$(MAKE) services.scheduler.install
	$(MAKE) services.mcpdevid.install
	$(MAKE) services.harness-mcp.install
	$(MAKE) ui.harness.install
	$(MAKE) ui.analytics.install
	$(MAKE) ui.chat.install

install.py: ## Install python venvs for the ML services
	$(MAKE) services.kokoro.install.python
	$(MAKE) services.categorizer.install.python

start: ## Start the harness stack; Ctrl+C closes the terminal host and shells
	@exec sh scripts/start "$(MAKE)"

.PHONY: up down stop infrastructure.local-stack.help infrastructure.local-stack.start infrastructure.local-stack.up infrastructure.local-stack.down infrastructure.local-stack.stop

up:
	$(MAKE) -C infrastructure/local-stack up SERVICE="$(SERVICE)"

down:
	$(MAKE) -C infrastructure/local-stack down SERVICE="$(SERVICE)"

stop:
	$(MAKE) -C infrastructure/local-stack stop SERVICE="$(SERVICE)"

infrastructure.local-stack.help:
	$(MAKE) -C infrastructure/local-stack help

infrastructure.local-stack.start:
	$(MAKE) -C infrastructure/local-stack start

infrastructure.local-stack.up:
	$(MAKE) -C infrastructure/local-stack up SERVICE="$(SERVICE)"

infrastructure.local-stack.down:
	$(MAKE) -C infrastructure/local-stack down SERVICE="$(SERVICE)"

infrastructure.local-stack.stop:
	$(MAKE) -C infrastructure/local-stack stop SERVICE="$(SERVICE)"

# Sqitch database db/analytics
.PHONY: help db.analytics.help db.analytics.init db.analytics.render db.analytics.deploy db.analytics.status db.analytics.verify db.analytics.revert

help: db.analytics.help

db.analytics.help:
	@echo 'db/analytics: db.analytics.init db.analytics.render db.analytics.deploy db.analytics.status db.analytics.verify db.analytics.revert'
	@$(MAKE) --no-print-directory -C db/analytics help

db.analytics.init: ## Create the analytics database
	$(MAKE) -C db/analytics init

db.analytics.render: ## Render analytics Sqitch config using env-dir
	$(MAKE) -C db/analytics render

db.analytics.deploy: ## Deploy pending analytics Sqitch changes
	$(MAKE) -C db/analytics deploy

db.analytics.status: ## Show analytics Sqitch status
	$(MAKE) -C db/analytics status

db.analytics.verify: ## Run analytics Sqitch verify scripts
	$(MAKE) -C db/analytics verify

db.analytics.revert: ## Refuse revert (forward-only)
	$(MAKE) -C db/analytics revert

# Sqitch database db/harness
.PHONY: help db.harness.help db.harness.init db.harness.deploy db.harness.status db.harness.verify db.harness.revert

help: db.harness.help

db.harness.help:
	@echo 'db/harness: db.harness.init db.harness.deploy db.harness.status db.harness.verify db.harness.revert'
	@$(MAKE) --no-print-directory -C db/harness help

db.harness.init:
	$(MAKE) -C db/harness init

db.harness.deploy:
	$(MAKE) -C db/harness deploy

db.harness.status:
	$(MAKE) -C db/harness status

db.harness.verify:
	$(MAKE) -C db/harness verify

db.harness.revert:
	$(MAKE) -C db/harness revert

# Sqitch database db/mcpdevid
.PHONY: help db.mcpdevid.help db.mcpdevid.init db.mcpdevid.deploy db.mcpdevid.status db.mcpdevid.verify db.mcpdevid.revert

help: db.mcpdevid.help

db.mcpdevid.help:
	@echo 'db/mcpdevid: db.mcpdevid.init db.mcpdevid.deploy db.mcpdevid.status db.mcpdevid.verify db.mcpdevid.revert'
	@$(MAKE) --no-print-directory -C db/mcpdevid help

db.mcpdevid.init:
	$(MAKE) -C db/mcpdevid init

db.mcpdevid.deploy:
	$(MAKE) -C db/mcpdevid deploy

db.mcpdevid.status:
	$(MAKE) -C db/mcpdevid status

db.mcpdevid.verify:
	$(MAKE) -C db/mcpdevid verify

db.mcpdevid.revert:
	$(MAKE) -C db/mcpdevid revert

# Kanban shares the harness UI and nginx entry point.
.PHONY: services.kanban.help services.kanban.install services.kanban.prepare services.kanban.start db.kanban.help db.kanban.init db.kanban.render db.kanban.deploy db.kanban.status db.kanban.verify db.kanban.revert infrastructure.kanban.register

help: services.kanban.help db.kanban.help

services.kanban.help:
	@echo 'services/kanban: services.kanban.install services.kanban.prepare services.kanban.start'
	@echo 'infrastructure/kanban: infrastructure.kanban.register (register toolkit ports and database)'
	@$(MAKE) --no-print-directory -C services/kanban help

services.kanban.install:
	$(MAKE) -C services/kanban install

services.kanban.prepare:
	$(MAKE) -C services/kanban prepare

services.kanban.start:
	$(MAKE) -C services/kanban start

db.kanban.help:
	@echo 'db/kanban: db.kanban.init db.kanban.render db.kanban.deploy db.kanban.status db.kanban.verify db.kanban.revert'
	@$(MAKE) --no-print-directory -C db/kanban help

db.kanban.init: ## Create the kanban database
	$(MAKE) -C db/kanban init

db.kanban.render: ## Render kanban Sqitch config using env-dir
	$(MAKE) -C db/kanban render

db.kanban.deploy: ## Deploy pending kanban Sqitch changes
	$(MAKE) -C db/kanban deploy

db.kanban.status: ## Show kanban Sqitch status
	$(MAKE) -C db/kanban status

db.kanban.verify: ## Run kanban Sqitch verify scripts
	$(MAKE) -C db/kanban verify

db.kanban.revert: ## Refuse revert (forward-only)
	$(MAKE) -C db/kanban revert

infrastructure.kanban.register:
	$(MAKE) -C infrastructure/kanban register

# Sqitch database db/chatgpt
.PHONY: help db.chat.help db.chat.init db.chat.deploy db.chat.status db.chat.verify db.chat.revert

db.chat.help:
	@echo 'db/chatgpt: db.chat.init db.chat.deploy db.chat.status db.chat.verify db.chat.revert'
	@$(MAKE) --no-print-directory -C db/chat help

db.chat.init:
	$(MAKE) -C db/chat init

db.chat.deploy:
	$(MAKE) -C db/chat deploy

db.chat.status:
	$(MAKE) -C db/chat status

db.chat.verify:
	$(MAKE) -C db/chat verify

db.chat.revert:
	$(MAKE) -C db/chat revert

.PHONY: services.chat.help services.chat.install services.chat.build services.chat.start ui.chat.help ui.chat.install ui.chat.build ui.chat.start ui.chat.bounce infrastructure.chat.help infrastructure.chat.reload

services.chat.help:
	$(MAKE) -C services/chat help

services.chat.install: packages.spellcheck.install
	$(MAKE) -C services/chat install.local

services.chat.build:
	$(MAKE) -C services/chat build

services.chat.start:
	$(MAKE) -C services/chat start

ui.chat.help:
	$(MAKE) -C ui/chat help

ui.chat.install:
	$(MAKE) -C ui/chat install

ui.chat.build:
	$(MAKE) -C ui/chat build

ui.chat.start:
	$(MAKE) -C ui/chat start

ui.chat.bounce:
	$(MAKE) -C ui/chat bounce

infrastructure.chat.help:
	$(MAKE) -C infrastructure/chat help

infrastructure.chat.reload:
	$(MAKE) -C infrastructure/chat reload

.PHONY: services.kokoro.help services.kokoro.install services.kokoro.install.js services.kokoro.install.python services.kokoro.install.model services.kokoro.build services.kokoro.start services.kokoro.consumer services.kokoro.package services.kokoro.deploy services.kokoro.bounce

services.kokoro.help services.kokoro.install services.kokoro.install.js services.kokoro.install.python services.kokoro.install.model services.kokoro.build services.kokoro.start services.kokoro.consumer services.kokoro.package services.kokoro.deploy services.kokoro.bounce:
	$(MAKE) -C services/kokoro $(patsubst services.kokoro.%,%,$@)

.PHONY: services.wavenet.help services.wavenet.install services.wavenet.start services.wavenet.bounce

services.wavenet.help services.wavenet.install services.wavenet.start services.wavenet.bounce:
	$(MAKE) -C services/wavenet $(patsubst services.wavenet.%,%,$@)

.PHONY: services.qwen4.help services.qwen4.install services.qwen4.install.js services.qwen4.install.python services.qwen4.install.quant services.qwen4.install.model services.qwen4.build services.qwen4.start services.qwen4.consumer services.qwen4.package services.qwen4.deploy

services.qwen4.help services.qwen4.install services.qwen4.install.js services.qwen4.install.python services.qwen4.install.quant services.qwen4.install.model services.qwen4.build services.qwen4.start services.qwen4.consumer services.qwen4.package services.qwen4.deploy:
	$(MAKE) -C services/qwen4 $(patsubst services.qwen4.%,%,$@)

.PHONY: infrastructure.qwen4.help infrastructure.qwen4.install infrastructure.qwen4.start infrastructure.qwen4.consumer infrastructure.qwen4.package infrastructure.qwen4.deploy

infrastructure.qwen4.help infrastructure.qwen4.install infrastructure.qwen4.start infrastructure.qwen4.consumer infrastructure.qwen4.package infrastructure.qwen4.deploy:
	$(MAKE) -C infrastructure/qwen4 $(patsubst infrastructure.qwen4.%,%,$@)

.PHONY: services.deepseek.help
services.deepseek.help:
	$(MAKE) -C services/deepseek help

.PHONY: infrastructure.runpod.deepseek-4.1.help infrastructure.runpod.deepseek-4.1.cache infrastructure.runpod.deepseek-4.1.deploy
infrastructure.runpod.deepseek-4.1.help infrastructure.runpod.deepseek-4.1.cache infrastructure.runpod.deepseek-4.1.deploy:
	$(MAKE) -C infrastructure/runpod/deepseek-4.1 $(patsubst infrastructure.runpod.deepseek-4.1.%,%,$@)
