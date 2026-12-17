.DEFAULT_GOAL := help
.PHONY: install build start help

help:
	@echo "Available commands:"
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start     Record the UTC launch time in .start and run in the foreground"
	@echo "  up        Start WaveNet under the running supervisor"
	@echo "  down      Stop WaveNet and leave the supervisor running"
	@echo "  stop      Same as down"
	@echo "  bounce    Restart supervised WaveNet and reread its environment"
	@echo "  help      Show this help message"
	@printf '%s\n' '  Requires Node.js 20 or newer and Google Cloud Text-to-Speech access with billing enabled.'
	@printf '%s\n' '  Enable the API: gcloud services enable texttospeech.googleapis.com --project=PROJECT_ID'
	@printf '%s\n' '  Local ADC: gcloud auth application-default login'
	@printf '%s\n' '  Set its quota project: gcloud auth application-default set-quota-project PROJECT_ID'
	@printf '%s\n' '  Or supply GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/to/credentials.json outside this repository.'
	@printf '%s\n' '  The official Google SDK also supports attached workload/service-account ADC.'
	@printf '%s\n' '  Credentials need permission to use Cloud TTS and the quota project. Do not commit credentials.'
	@printf '%s\n' '  Authentication: https://docs.cloud.google.com/text-to-speech/docs/authentication'
	@printf '%s\n' '  Shell environment overrides env-dir/$${ENV_USER:-$$USER}, which overrides env-dir/default.'
	@printf '%s\n' '  HOST=127.0.0.1 PORT=6019; PORT can be overridden when invoking make start.'
	@printf '%s\n' '  WAVENET_VOICE=en-US-Wavenet-F; must exist in the Google WaveNet catalog.'
	@printf '%s\n' '  WAVENET_LANGUAGE_CODE is optional and overrides the default voice language only.'
	@printf '%s\n' '  Other selected voices use the language in their Google voice name.'
	@printf '%s\n' '  WAVENET_TIMEOUT_MS=15000 (1000..30000) includes catalog lookup and all audio chunks.'
	@printf '%s\n' '  Keep WAVENET_TIMEOUT_MS below the voice service overall TTS_TIMEOUT_MS.'
	@printf '%s\n' '  WAVENET_MAX_CONCURRENCY=4 (1..16); excess requests receive 503 without queueing.'
	@printf '%s\n' '  POST /synthesize {"text":"Hello","voice":"en-US-Wavenet-F","speed":1} returns mono 24 kHz PCM16 WAV.'
	@printf '%s\n' '  Invalid, unknown, and non-WaveNet voice selections use WAVENET_VOICE.'
	@printf '%s\n' '  Limits: 32 KiB JSON, 4000 UTF-16 units / 16000 UTF-8 bytes, speed 0.5..2, 32 MiB WAV.'
	@printf '%s\n' '  Text is split at Unicode character boundaries into at most 5000 UTF-8 bytes per Google call.'
	@printf '%s\n' '  Chunks run sequentially with retries disabled; PCM is combined under a single WAV header.'
	@printf '%s\n' '  GET /voices returns available, defaultVoice, and WaveNet-only voices with id, label, speakers.'
	@printf '%s\n' '  The voice catalog is cached for five minutes. Provider failures return 502/503/504.'
	@printf '%s\n' '  GET /healthz is local liveness only; cloudAvailable records the last upstream result.'
	@printf '%s\n' '  Routes also accept /wavenet prefixes. Client disconnect cancels remaining SDK work.'
	@printf '%s\n' '  The calling voice service owns provider selection and Piper fallback.'

install:
	npm install

build:
	npm run build --if-present

start:
	@exec ./scripts/start-local

.PHONY: up down stop bounce
up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ wavenet
