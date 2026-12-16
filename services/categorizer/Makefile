PYTHON ?= python3
.PHONY: install install.js install.python install.model build start consumer help

.PHONY: bounce

help:
	@printf '%s\n' '  bounce    Restart supervised API and consumer; reread configured env'
	@echo "Available commands:"
	@echo "  install         Install node deps and the python venv"
	@echo "  install.js      Install node deps only"
	@echo "  install.python  Create cli/.venv and install cli/requirements.txt"
	@echo "  install.model   Prefetch LLM_MODEL weights (otherwise fetched on the first job)"
	@echo "  build           Run the build script, if configured"
	@echo "  start           Start the HTTP service in the foreground"
	@echo "  consumer        Drain the filesystem queue in the foreground"
	@echo "  help            Show this help message"
	@echo "  Remote text: set LLM_REMOTE_ENABLED=true, LLM_REMOTE_URL (full /api/run URL), LLM_REMOTE_PROVIDER and LLM_REMOTE_MODEL in the consumer env"
	@echo "  Remote mode needs Python 3 only; install skips GPU dependencies"

bounce: ## Restart supervised API and consumer; reread configured env
	@sh ../../infrastructure/local-stack/bounce categorizer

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
	./scripts/run-with-env-dir ./env-dir npm start

consumer:
	./scripts/run-with-env-dir ./env-dir sh ./run-consumer
