.DEFAULT_GOAL := help
.PHONY: install install.local build start help read-reference

help:
	@echo "Available Chat commands:"
	@echo "  install   Install Chat and shared spellcheck dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start     Record the UTC launch time in .start and run Chat in the foreground"
	@echo "  up        Start Chat under the running supervisor"
	@echo "  down      Stop Chat and leave the supervisor running"
	@echo "  stop      Same as down"
	@echo "  bounce    Restart supervised Chat and reload its environment"
	@echo "  read-reference REFS='chatgpt_c_... chatgpt_m_...'  Read visible records as JSON"
	@echo "  help      Show this help message"
	@echo "Requires Node.js 22+, installed dependencies, PostgreSQL 14, and deployed db/chatgpt Sqitch changes."
	@echo "DATABASE_URL is required. HOST/PORT default to localhost:6014."
	@echo "OPENROUTER_SERVICE_URL defaults to http://localhost:6024. Configure OPENROUTER_API_KEY on the OpenRouter service."
	@echo "VENICE_SERVICE_URL defaults to http://localhost:6025. Configure VENICE_API_KEY on the Venice service."
	@echo "HEXAPI_SERVICE_URL defaults to http://localhost:6026. Configure HEX_API_KEY on the HEX service."
	@echo "RELAYLLM_SERVICE_URL defaults to http://localhost:6027. Configure RELAYLLM_API_KEY on the RelayLLM service."
	@echo "Chat checks spelling locally. HARNESS_SPELLCHECK_URL defaults to http://127.0.0.1:6060/spellcheck for generation requests."
	@echo "HARNESS_SPELLCHECK_TIMEOUT_MS defaults to 20000; correction runs after receipt and falls back to the original text on failure."
	@echo "CHATGPT_CALLBACK_PORT defaults to 6018, bound only to 127.0.0.1."
	@echo "OAuth callback: http://127.0.0.1:6018/auth/callback (use the configured callback port)."
	@echo "CHATGPT_STATE_DIR defaults to ~/.local/state/harness/chatgpt; keep it private and persistent."
	@echo "HARNESS_WRITE_DIR defaults to ~/.harness; attachments use <WriteDir>/chatgpt/attachments/<account-id>/<attachment-id>."
	@echo "Attachment downloads require a session and X-ChatGPT-Account at GET /conversations/<chat-id>/attachments/<attachment-id>."
	@echo "CHATGPT_FILES_DIR defaults to CHATGPT_STATE_DIR/files; files use <account-id>/<workspace-id>/ or <account-id>/_default/."
	@echo "Legacy files directly under <account-id>/ stay untouched. Copy selected regular files into _default/ explicitly if needed."
	@echo "File tools require Linux /proc/self/fd, limit text files to 1 MiB, and list up to 100 entries."
	@echo "search_files requires ripgrep (rg) on PATH and searches account text files with optional folder scope."
	@echo "fetch reads public HTTP(S) URLs independently of file tools; no search provider or API key."
	@echo "Fetch defaults: max_length=5000, start_index=0, raw=false; max_length is 1-100000."
	@echo "Fetch limits: 20 seconds, 5 redirects, 2 MiB compressed/decoded body, 4 Mi characters, 8 concurrent requests."
	@echo "MCP: POST /mcp with the signed-in session cookie, an allowed Origin, application/json Content-Type, and Accept: application/json, text/event-stream."
	@echo "MCP is stateless JSON over Streamable HTTP; initialize, ping, tools/list and tools/call are supported; GET returns 405."
	@echo "Reference lookup: GET /references/<reference> and MCP read_reference {reference_id, workspace_id?}."
	@echo "References use chatgpt_c_<32 lowercase UUID hex> for chats and chatgpt_m_<32 lowercase UUID hex> for messages."
	@echo "HTTP/MCP lookup uses the selected account and the referenced workspace; an optional workspace_id constrains the lookup (null means default)."
	@echo "Local lookup: ./scripts/read-reference <reference> [...], using DATABASE_URL or the existing env-dir database profile."
	@echo "Local lookup uses read-only database access across accounts, without a browser cookie; returns visible records only."
	@echo "Use MCP-Protocol-Version: 2025-11-25 after initialization (2025-06-18 and 2025-03-26 also supported)."
	@echo "Uploads: POST /uploads {path} returns a single-use PUT url (15 min) that writes into the account workspace."
	@echo "CHATGPT_ALLOWED_ORIGINS accepts comma-separated exact browser origins for the proxy or Vite UI."
	@echo "Defaults allow HTTP on localhost, www.localhost, and this machine's IP addresses at ports 6060 and 6015."
	@echo "Set CHATGPT_COOKIE_SECURE=true when the UI is served over HTTPS."
	@echo "Run one service instance per database. OAuth uses ChatGPT consent; no API key or client secret."

.PHONY: up down stop bounce
up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ chat

install: install.local
	$(MAKE) -C ../../packages/spellcheck install

install.local:
	npm install

read-reference:
	@./scripts/read-reference $(REFS)

build:
	npm run build --if-present

start:
	@exec sh ./scripts/start
