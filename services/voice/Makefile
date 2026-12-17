.DEFAULT_GOAL := help
.PHONY: install build start help

.PHONY: up down stop bounce

help:
	@echo "Available commands:"
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start     Record the UTC start time in .start and run voice in the foreground"
	@echo "  up        Start voice under the running supervisor"
	@echo "  down      Stop supervised voice processes and leave the supervisor running"
	@echo "  stop      Alias for down"
	@echo "  bounce    Restart supervised voice processes and reload the environment"
	@echo "  help      Show this help message"
	@printf '%s\n' '  Dictation: set env-dir/$${ENV_USER:-$$USER}/VOICE_ENABLED to true and configure OPENAI_API_KEY, then restart.'
	@printf '%s\n' '  VOICE_ENABLED defaults to false. Set OPENAI_API_KEY in the environment or env-dir/$${ENV_USER:-$$USER}/OPENAI_API_KEY.'
	@printf '%s\n' '  Do not add an empty default OPENAI_API_KEY file: env-dir files override inherited values.'
	@printf '%s\n' '  Optional model: env-dir/$${ENV_USER:-$$USER}/VOICE_TRANSCRIPTION_MODEL (default: gpt-transcribe).'
	@printf '%s\n' '  Dictation returns raw transcript segments; clients combine them before rewriting.'
	@printf '%s\n' '  POST /api/voice/rewrite: {"text":"..."} simplifies a complete transcript.'
	@printf '%s\n' '  VOICE_REWRITE_URL defaults to http://127.0.0.1:6000/api/speech-rewrite. Restart after changes.'
	@printf '%s\n' '  Rewrites run in _system with Grok 4.7, then Claude Code Haiku on failure. Both failures preserve the transcript.'
	@printf '%s\n' '  Harness session dictation rewrites after exact-word prompt matching and replacements.'
	@printf '%s\n' '  TTS: set TTS_ENABLED=true in the environment or env-dir/$${ENV_USER:-$$USER}/TTS_ENABLED, then restart.'
	@printf '%s\n' '  TTS_ENABLED enables Kokoro and Piper independently of dictation. WAVENET_ENABLED also requires TTS_ENABLED.'
	@printf '%s\n' '  TTS_PROVIDER defaults to kokoro. TTS_FALLBACKS defaults to piper and accepts comma-separated provider IDs in order.'
	@printf '%s\n' '  Omit provider to use the default and retry available fallbacks on engine failures. An explicit provider stays pinned.'
	@printf '%s\n' '  Set provider to kokoro, piper, wavenet or openai in POST /api/voice/speech or /api/voice/speech/aligned and GET /api/voice/voices?provider=...'
	@printf '%s\n' '  Unknown or disabled selections return 400. A configured Kokoro engine that is still loading returns 503 without a fallback.'
	@printf '%s\n' '  KOKORO_URL defaults to http://localhost:6017 (base URL). KOKORO_VOICE defaults to af_heart.'
	@printf '%s\n' '  Kokoro GET /healthz has a 500 ms deadline. Readiness is cached for 5 seconds.'
	@printf '%s\n' '  Local provider voice lookups have a 3000 ms deadline. Local provider request errors do not trigger fallback.'
	@printf '%s\n' '  Piper uses http://127.0.0.1:$${PIPER_PORT:-5000}. PIPER_VOICE defaults to en_US-hifi_tts_92-medium.'
	@printf '%s\n' '  Install Piper and models with make -C ../../infrastructure/voice piper-install; make start at the root starts both engines.'
	@printf '%s\n' '  TTS_TIMEOUT_MS defaults to 120000 (1000..120000), including voice lookup and audio download. Kokoro inference deadline: 110000 ms.'
	@printf '%s\n' '  Restart after config changes. Timeouts and client disconnects abort forwarding; Kokoro holds its inference slot until completion.'
	@printf '%s\n' '  OPENAI_API_KEY enables the openai provider independently of TTS_ENABLED. OPENAI_TTS_MODEL defaults to tts-1 and OPENAI_TTS_VOICE to alloy.'
	@printf '%s\n' '  OpenAI ignores pitch and synthesizes up to four sentences concurrently.'
	@printf '%s\n' '  POST /api/voice/speech: application/json {"text":"..."} -> audio/wav, no-store.'
	@printf '%s\n' '  VOICE_CACHE_DIR defaults to ~/.harness/voice-cache. WAV keys hash the effective provider, spoken text and synthesis settings.'
	@printf '%s\n' '  The legacy /api/voice/wavenet/ speech, aligned speech and voices routes always select wavenet.'
	@printf '%s\n' '  WAVENET_ENABLED defaults to false and requires exact true. WAVENET_URL defaults to http://127.0.0.1:6019.'
	@printf '%s\n' '  WAVENET_TIMEOUT_MS defaults to 15000 (1000..60000), capped at TTS_TIMEOUT_MS, including catalog lookup and audio download.'
	@printf '%s\n' '  WaveNet uses POST /synthesize and GET /voices. Health checks are optional and are not required by this API.'
	@printf '%s\n' '  Optional speech fields include speed (0.5..2, default 1), voice (catalog ID), speakerId (Piper only) and pitch (WaveNet only).'
	@printf '%s\n' '  Unknown saved voice IDs use the active catalog default and discard the saved speaker ID.'
	@printf '%s\n' '  Limits: 32 KiB JSON, 4000 UTF-16 text units / 16000 UTF-8 bytes, 32 MiB 16-bit PCM WAV.'
	@printf '%s\n' '  Concurrency: one active speech request and two active voice catalog requests shared across local and cloud routes per API process.'
	@printf '%s\n' '  Fallback shares TTS_TIMEOUT_MS with the initial attempt; no retry after timeout or client disconnect.'
	@printf '%s\n' '  Input errors preserve 400, 413, 415 and 422 before provider calls. Local engine request errors remain unchanged. Capacity returns 503 with Retry-After: 1.'
	@printf '%s\n' '  GET /api/voice/config returns providers [{id, available}], defaultProvider, speechAvailable (dictation), ttsAvailable (default enabled) and wavenetAvailable.'
	@printf '%s\n' '  Dictation records usage metadata in VOICE_USAGE_DIR (default: ~/.harness/voice-usage), without audio or transcripts.'
	@printf '%s\n' '  Set the same VOICE_USAGE_DIR for services/harness to show local activity in Usage. Billing uses its separate OPENAI_ADMIN_KEY.'

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ voice

install:
	npm install

build:
	npm run build --if-present

start:
	@exec ./scripts/start npm start
