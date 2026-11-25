.DEFAULT_GOAL := help
.PHONY: install build start help

.PHONY: bounce

help:
	@printf '%s\n' '  bounce    Restart supervised app processes; reread configured env'
	@echo "Available commands:"
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start     Start the voice API in the foreground"
	@echo "  help      Show this help message"
	@printf '%s\n' '  Dictation: set env-dir/$${ENV_USER:-$$USER}/VOICE_ENABLED to true and configure OPENAI_API_KEY, then restart.'
	@printf '%s\n' '  VOICE_ENABLED defaults to false. Set OPENAI_API_KEY in the environment or env-dir/$${ENV_USER:-$$USER}/OPENAI_API_KEY.'
	@printf '%s\n' '  Do not add an empty default OPENAI_API_KEY file: env-dir files override inherited values.'
	@printf '%s\n' '  Optional model: env-dir/$${ENV_USER:-$$USER}/VOICE_TRANSCRIPTION_MODEL (default: gpt-transcribe).'
	@printf '%s\n' '  TTS: set TTS_ENABLED=true in the environment or env-dir/$${ENV_USER:-$$USER}/TTS_ENABLED, then restart.'
	@printf '%s\n' '  TTS is local and independent of VOICE_ENABLED and OPENAI_API_KEY. Disabled by default.'
	@printf '%s\n' '  Setup: make -C ../../infrastructure/voice help (Piper install, voice download, foreground start).'
	@printf '%s\n' '  PIPER_PORT defaults to 5000 (1..65535). Endpoint is always http://127.0.0.1:PORT/synthesize.'
	@printf '%s\n' '  TTS_TIMEOUT_MS defaults to 30000 (1000..120000). Restart after config changes.'
	@printf '%s\n' '  POST /api/voice/speech: application/json {"text":"..."} -> audio/wav, no-store.'
	@printf '%s\n' '  Limits: 32 KiB JSON, 4000 UTF-16 text units / 16000 UTF-8 bytes, 32 MiB WAV, one active synthesis.'
	@printf '%s\n' '  GET /api/voice/config: speechAvailable is dictation, ttsAvailable is TTS enabled (not an engine health check).'
	@printf '%s\n' '  Dictation records usage metadata in VOICE_USAGE_DIR (default: ~/.harness/voice-usage), without audio or transcripts.'
	@printf '%s\n' '  Set the same VOICE_USAGE_DIR for services/harness to show local activity in Usage. Billing uses its separate OPENAI_ADMIN_KEY.'

bounce: ## Restart supervised app processes; reread configured env
	@sh ../../infrastructure/local-stack/bounce voice

install:
	npm install

build:
	npm run build --if-present

start:
	./scripts/run-with-env-dir ./env-dir npm start
