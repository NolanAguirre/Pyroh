.DEFAULT_GOAL := help
.PHONY: help reload piper-install piper-download piper-start piper-up piper-down piper-restart

help:
	@echo 'reload  Reload nginx with voice API routing'
	@echo 'API     /api/voice/transcriptions and /api/voice/speech (also under /harness)'
	@echo 'piper-install   Create .venv and install Piper 1.8.0 with HTTP support (Python 3.9+ required)'
	@echo 'piper-download  Download the explicitly configured PIPER_VOICE into .models'
	@echo 'piper-start     Run Piper on 127.0.0.1 in the foreground; Ctrl-C stops it'
	@echo 'piper-up        Start Piper under the running local-stack supervisor'
	@echo 'piper-down      Stop supervised Piper and wait for it to exit'
	@echo 'piper-restart   Stop and start only supervised Piper'
	@printf '%s\n' '  Set PIPER_VOICE to a voice ID, such as <language>-<speaker>-<quality>. There is no default voice.'
	@printf '%s\n' '  Read that voice MODEL_CARD and meet its license terms before downloading:'
	@printf '%s\n' '  https://huggingface.co/rhasspy/piper-voices/tree/main'
	@printf '%s\n' '  Piper engine: GPL-3.0-or-later. Voice models have separate licenses.'
	@printf '%s\n' '  Use environment variables or services/voice/env-dir/$${ENV_USER:-$$USER}/{PIPER_VOICE,PIPER_PORT,TTS_ENABLED}.'
	@printf '%s\n' '  Both Piper targets load services/voice/env-dir; env-dir values override inherited variables.'
	@printf '%s\n' '  PIPER_PORT defaults to 5000; use the same setting for Piper and the voice API.'
	@printf '%s\n' '  Start the voice API separately with TTS_ENABLED=true. No cloud API key is needed.'
	@printf '%s\n' '  CPU inference only. Request cancellation closes HTTP but may not stop Piper inference already running.'

reload:
	$(MAKE) -C ../../services/nginx reload

piper-install:
	python3 -m venv .venv
	.venv/bin/python -m pip install -r requirements.txt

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
