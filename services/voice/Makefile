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
	@printf '%s\n' '  Dictation cleanup: VOICE_CLEANUP_URL is the spellcheck base URL (env-dir/default: http://127.0.0.1:6060/spellcheck).'
	@printf '%s\n' '  Set an empty env-dir/$${ENV_USER:-$$USER}/VOICE_CLEANUP_URL to disable cleanup. Restart after changes.'
	@printf '%s\n' '  VOICE_CLEANUP_TIMEOUT_MS defaults to 25000 (1000..25000), including queue wait and result download.'
	@printf '%s\n' '  Cleanup removes contextual fillers and redundant repeats. Errors, empty output, or changed/added/reordered tokens return the original transcript.'
	@printf '%s\n' '  Cleanup sends transcripts to the configured spellcheck generation endpoint and polls for results.'
	@printf '%s\n' '  TTS: set TTS_ENABLED=true in the environment or env-dir/$${ENV_USER:-$$USER}/TTS_ENABLED, then restart.'
	@printf '%s\n' '  TTS is independent of VOICE_ENABLED and OPENAI_API_KEY. Disabled by default.'
	@printf '%s\n' '  Local TTS prefers ready Kokoro and automatically falls back to local Piper on provider failures.'
	@printf '%s\n' '  KOKORO_URL defaults to http://localhost:6017 (base URL). KOKORO_VOICE defaults to af_heart.'
	@printf '%s\n' '  Kokoro GET /healthz has a 500 ms deadline on every request, allowing automatic recovery.'
	@printf '%s\n' '  Local provider voice lookups have a 3000 ms deadline. Local provider request errors do not trigger fallback.'
	@printf '%s\n' '  Piper uses http://127.0.0.1:$${PIPER_PORT:-5000}. PIPER_VOICE defaults to en_US-hifi_tts_92-medium.'
	@printf '%s\n' '  Install Piper and models with make -C ../../infrastructure/voice piper-install; make start at the root starts both engines.'
	@printf '%s\n' '  TTS_TIMEOUT_MS defaults to 120000 (1000..120000), including voice lookup and audio download. Kokoro inference deadline: 110000 ms.'
	@printf '%s\n' '  Restart after config changes. Timeouts and client disconnects abort forwarding; Kokoro holds its inference slot until completion.'
	@printf '%s\n' '  OpenAI TTS (short term): OPENAI_TTS_ENABLED=true with OPENAI_API_KEY sends local and cloud speech routes to OpenAI, skipping Kokoro, Piper and WaveNet.'
	@printf '%s\n' '  It enables TTS without TTS_ENABLED. OPENAI_TTS_MODEL defaults to tts-1 (honors speed). OPENAI_TTS_VOICE defaults to alloy. Pitch is ignored.'
	@printf '%s\n' '  POST /api/voice/speech: application/json {"text":"..."} -> audio/wav, no-store.'
	@printf '%s\n' '  Speech cache: VOICE_CACHE_DIR defaults to ~/.harness/voice-cache, storing WAV files by SHA-256 of final spoken text.'
	@printf '%s\n' '  Cache hits reuse recordings across providers and voice settings, even when synthesis is disabled. Cache errors allow normal synthesis.'
	@printf '%s\n' '  Cloud TTS: set WAVENET_ENABLED=true with TTS_ENABLED=true to synthesize uncached POST /api/voice/wavenet/speech and register GET /api/voice/wavenet/voices.'
	@printf '%s\n' '  WAVENET_ENABLED defaults to false and requires exact true. WAVENET_URL defaults to http://127.0.0.1:6019.'
	@printf '%s\n' '  WAVENET_TIMEOUT_MS defaults to 15000 (1000..60000), capped at TTS_TIMEOUT_MS, including catalog lookup and audio download.'
	@printf '%s\n' '  Cloud routes use WaveNet only, including catalogs. Upstream errors are returned without Piper fallback; timeouts return 504.'
	@printf '%s\n' '  WaveNet uses POST /synthesize and GET /voices. Health checks are optional and are not required by this API.'
	@printf '%s\n' '  Optional speech fields: speed (0.5..2, default 1), voice (catalog ID), speakerId (Piper only).'
	@printf '%s\n' '  Unknown saved voice IDs use the active catalog default and discard the saved speaker ID.'
	@printf '%s\n' '  Limits: 32 KiB JSON, 4000 UTF-16 text units / 16000 UTF-8 bytes, 32 MiB 16-bit PCM WAV.'
	@printf '%s\n' '  Concurrency: one active speech request and two active voice catalog requests shared across local and cloud routes per API process.'
	@printf '%s\n' '  Fallback shares TTS_TIMEOUT_MS with the initial attempt; no retry after timeout or client disconnect.'
	@printf '%s\n' '  Input errors preserve 400, 413, 415 and 422 before provider calls. Local engine request errors remain unchanged. Capacity returns 503 with Retry-After: 1.'
	@printf '%s\n' '  GET /api/voice/config: speechAvailable is dictation, ttsAvailable is TTS enabled, wavenetAvailable requires TTS_ENABLED=true and WAVENET_ENABLED=true (not health checks).'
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
