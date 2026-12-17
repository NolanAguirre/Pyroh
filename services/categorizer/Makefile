PYTHON ?= python3
.PHONY: install install.js install.python install.model build start consumer help

.PHONY: up down stop bounce

help:
	@echo "Available commands:"
	@echo "  install         Install node deps and the python venv"
	@echo "  install.js      Install node deps only"
	@echo "  install.python  Create cli/.venv and install cli/requirements.txt"
	@echo "  install.model   Prefetch LLM_MODEL weights (otherwise fetched on the first job)"
	@echo "  build           Run the build script, if configured"
	@echo "  start           Record the UTC launch time in .start and run the HTTP service in the foreground"
	@echo "  consumer        Drain the filesystem queue in the foreground"
	@echo "  up              Start the supervised API and consumer"
	@echo "  down            Stop the API and consumer and leave the supervisor running"
	@echo "  stop            Alias for down"
	@echo "  bounce          Restart the supervised API and consumer with the configured environment"
	@echo "  help            Show this help message"
	@echo "  Remote text: set LLM_REMOTE_ENABLED=true, LLM_REMOTE_URL (full /api/run URL), LLM_REMOTE_PROVIDER and LLM_REMOTE_MODEL in the consumer env"
	@echo "  Remote mode needs Python 3 only; install skips GPU dependencies"

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ categorizer

install:
	npm install
	./scripts/run-with-env-dir ./env-dir sh ../llm-client/install-python

install.js:
	npm install

install.python:
	"$(PYTHON)" -m venv cli/.venv
	cli/.venv/bin/pip install --upgrade pip
	# CUDA wheels can exceed Fedora's per-user /tmp quota. Stage on the venv filesystem.
	TMPDIR="$${TMPDIR:-$(CURDIR)/cli/.venv}" cli/.venv/bin/pip install -r cli/requirements.txt

install.model:
	./scripts/run-with-env-dir ./env-dir sh ./run-consumer --download

build:
	npm run build --if-present

start:
	@exec ./scripts/run-with-env-dir ./env-dir ../../scripts/start-service npm start

consumer:
	./scripts/run-with-env-dir ./env-dir sh ./run-consumer
