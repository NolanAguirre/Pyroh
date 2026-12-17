.DEFAULT_GOAL := help
.PHONY: install build start help install.model package deploy
PYTHON ?= python3
TORCH_BACKEND ?= cpu
REMOTE_TARGET ?=
RELEASE_DIR := $(abspath ../../tmp/kokoro-release)

help:
	@echo "Available commands:"
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start           Start only the Node API in the foreground and record UTC in .start"
	@echo "  install.js      Install node dependencies only"
	@echo "  install.python  Create cli/.venv and install pinned Python dependencies"
	@echo "  install.model   Cache Kokoro weights and bundled English voices without starting a server"
	@echo "  consumer        Drain the filesystem queue in a separate Python process"
	@echo "  up              Start the supervised API and consumer"
	@echo "  down            Stop the API and consumer, leaving the supervisor running"
	@echo "  stop            Same as down"
	@echo "  bounce          Restart the supervised API and consumer"
	@echo "  package         Package separate API and consumer releases"
	@echo "  deploy          Deploy both to an explicit REMOTE_TARGET on one host"
	@echo "  help      Show this help message"
	@printf '%s\n' '  Requires Python 3.10..3.12 with venv; use PYTHON=python3.12 if needed.'
	@printf '%s\n' '  CPU install (default): make install TORCH_BACKEND=cpu'
	@printf '%s\n' '  GTX 1080 / Linux x86_64: make install TORCH_BACKEND=cu126'
	@printf '%s\n' '  CUDA uses pinned PyTorch 2.14.1+cu126, with Pascal support and a CUDA 12.6-compatible NVIDIA driver.'
	@printf '%s\n' '  Set env-dir/$${ENV_USER:-$$USER}/KOKORO_DEVICE to cpu (default), cuda, or auto, then restart.'
	@printf '%s\n' '  Python packages include espeak-ng support and English spaCy data. Model download needs Hugging Face access.'
	@printf '%s\n' '  make install.model preloads the model and 11 English voices. Otherwise the worker fetches them on startup.'
	@printf '%s\n' '  HF_HOME may select the Hugging Face cache. Models stay loaded in RAM across requests.'
	@printf '%s\n' '  CUDA inference holds the generated GPU_LOCK_PATH; weights return to CPU before releasing it.'
	@printf '%s\n' '  KOKORO_CPU_THREADS defaults to 2.'
	@printf '%s\n' '  KOKORO_TIMEOUT_MS defaults to 110000; KOKORO_STARTUP_TIMEOUT_MS defaults to 300000.'
	@printf '%s\n' '  Concurrent requests queue on disk; one consumer processes them in order.'
	@printf '%s\n' '  POST /run requires text, voice and speed in JSON and returns mono 24 kHz PCM16 WAV.'
	@printf '%s\n' '  GET /options lists supported voices and limits. GET /healthz reports readiness and busy state.'
	@printf '%s\n' '  Limits: 32 KiB JSON, 4000 UTF-16 units / 16000 UTF-8 bytes, speed 0.5..2, 32 MiB WAV.'
	@printf '%s\n' '  QUEUE_DIR must be the same host-local directory for the API and consumer.'
	@printf '%s\n' '  KOKORO_TIMEOUT_MS includes queue wait; the consumer enforces each job deadline.'
	@printf '%s\n' '  KOKORO_STARTUP_TIMEOUT_MS bounds consumer imports and model loading.'
	@printf '%s\n' '  s6 runs services.kokoro.start and services.kokoro.consumer independently.'
	@printf '%s\n' '  Remote: make deploy REMOTE_TARGET=<configured-target>; both services run on that host.'
	@printf '%s\n' '  Configure env-dir/production for the remote HOST, QUEUE_DIR, GPU_LOCK_PATH and KOKORO_DEVICE.'
	@printf '%s\n' '  Remote consumer venv: /var/service-dir/harness-kokoro-consumer/venv (host-installed).'
	@printf '%s\n' '  The packaged consumer/install accepts python3.12 and cpu or cu126; run as root on the host.'
	@printf '%s\n' '  Grant both runtime users read/write access to QUEUE_DIR and the consumer access to GPU_LOCK_PATH.'
	@printf '%s\n' '  Point services/voice KOKORO_URL at the remote API or the /api/models/kokoro/ proxy.'

install:
	npm install
	$(MAKE) install.python

build:
	npm run build --if-present

start:
	@exec ./scripts/start

.PHONY: up down stop bounce
up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ kokoro

.PHONY: install.js install.python consumer

install.js:
	npm install

install.python:
	sh ./scripts/install-python "$(PYTHON)" "$(TORCH_BACKEND)"

install.model:
	./scripts/run-with-env-dir ./env-dir cli/.venv/bin/python3 cli/consumer.py --download

consumer:
	./scripts/run-with-env-dir ./env-dir ./run-consumer

package:
	sh scripts/package

deploy:
	@test -n "$(REMOTE_TARGET)" || { echo 'REMOTE_TARGET is required; deploy the API and consumer to the same host' >&2; exit 2; }
	$(MAKE) package
	remote deploy harness kokoro-consumer "$(RELEASE_DIR)/kokoro-consumer" --to "$(REMOTE_TARGET)"
	remote deploy harness kokoro "$(RELEASE_DIR)/kokoro" --to "$(REMOTE_TARGET)"
