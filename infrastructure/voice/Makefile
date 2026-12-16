PYTHON ?= python3
.DEFAULT_GOAL := help
.PHONY: help reload open-http piper-install piper-download piper-start piper-up piper-down piper-restart

help:
	@echo 'Speech synthesis prefers ready Kokoro with automatic local Piper fallback.'
	@echo 'Root make start starts both engines. Kokoro setup: make -C ../../services/kokoro help'
	@echo 'reload  Reload nginx with voice API routing'
	@echo 'open-http URL=http://host:6060/harness/ [CHROME_BIN=/path/to/chrome]  Run on the Linux or macOS client.'
	@echo '  Chrome or Chromium trusts only this HTTP origin in a separate persistent profile. Allow the mic when prompted.'
	@echo '  Use a trusted host and network. HTTP traffic, including audio, is unencrypted.'
	@echo 'API     /api/voice/transcriptions and /api/voice/speech (also under /harness)'
	@echo 'piper-install   Install Piper 1.8.0 with HTTP support and the five-voice bundle (Python 3.9+)'
	@echo 'piper-download  Add missing bundled voices, configured PIPER_VOICE and upstream model cards to .models'
	@echo 'piper-start     Run Piper on 127.0.0.1 in the foreground; Ctrl-C stops it'
	@echo 'piper-up        Start Piper under the running local-stack supervisor'
	@echo 'piper-down      Stop supervised Piper and wait for it to exit'
	@echo 'piper-restart   Stop and start only supervised Piper'
	@printf '%s\n' '  Bundle: hifi_tts_92 (Cori Samuel), alba, ljspeech, john and norman; IDs are in piper-voices.'
	@printf '%s\n' '  The first entry, en_US-hifi_tts_92-medium, is the default. PIPER_VOICE overrides it.'
	@printf '%s\n' '  A custom PIPER_VOICE is downloaded in addition to the bundle. Existing files are kept.'
	@printf '%s\n' '  Source: https://huggingface.co/rhasspy/piper-voices/tree/main'
	@printf '%s\n' '  Each voice retains its upstream attribution in .models/<voice>.MODEL_CARD.'
	@printf '%s\n' '  Hi-Fi TTS and Alba datasets: CC BY 4.0; Alba is fine-tuned from Hi-Fi TTS.'
	@printf '%s\n' '  LJ Speech, John and Norman datasets: public domain. See each MODEL_CARD for provenance.'
	@printf '%s\n' '  Piper engine: GPL-3.0-or-later. Voice models have separate licenses.'
	@printf '%s\n' '  Use environment variables or services/voice/env-dir/$${ENV_USER:-$$USER}/{PIPER_VOICE,PIPER_PORT,TTS_ENABLED}.'
	@printf '%s\n' '  Piper targets load services/voice/env-dir; env-dir values override inherited variables.'
	@printf '%s\n' '  Install and download never start Piper. Use a separate start command when ready.'
	@printf '%s\n' '  PIPER_PORT defaults to 5000 on 127.0.0.1 for both the engine and voice API fallback.'
	@printf '%s\n' '  The voice API prefers KOKORO_URL and uses PIPER_VOICE when switching to Piper.'
	@printf '%s\n' '  CPU inference only. Request cancellation closes HTTP but may not stop Piper inference already running.'

reload:
	$(MAKE) -C ../../services/nginx reload

ifneq ($(filter open-http,$(MAKECMDGOALS)),)
override URL := $(value URL)
override CHROME_BIN := $(value CHROME_BIN)
export URL CHROME_BIN
endif

open-http:
	@./scripts/open-http "$$URL"

piper-install:
	"$(PYTHON)" -m venv .venv
	.venv/bin/python -m pip install -r requirements.txt
	$(MAKE) piper-download

piper-download:
	../../services/voice/scripts/run-with-env-dir ../../services/voice/env-dir ./scripts/piper download

piper-start:
	../../services/voice/scripts/run-with-env-dir ../../services/voice/env-dir ./scripts/piper start

piper-up:
	$(MAKE) -C ../local-stack up SERVICE=infrastructure.voice.piper-start

piper-down:
	$(MAKE) -C ../local-stack down SERVICE=infrastructure.voice.piper-start

piper-restart:
	$(MAKE) -C ../local-stack restart SERVICE=infrastructure.voice.piper-start
