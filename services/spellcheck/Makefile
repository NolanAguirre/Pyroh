.PHONY: install install.js install.python install.model build start consumer package deploy help

REMOTE_TARGET ?= workstation
RELEASE_DIR := $(abspath ../../tmp/spellcheck-release)

.PHONY: bounce

help:
	@printf '%s\n' '  bounce    Restart supervised app processes; fails while absent from the stack'
	@echo "Available commands:"
	@echo "  install         Install node and python dependencies"
	@echo "  install.js      Install node dependencies only"
	@echo "  install.python  Create cli/.venv and install cli/requirements.txt"
	@echo "  install.model   Prefetch LLM_MODEL weights (otherwise fetched on the first job)"
	@echo "  build           Run the build script, if configured"
	@echo "  start           Start the service in the background"
	@echo "  consumer        Drain the filesystem queue in the foreground"
	@echo "  package         Package API and consumer releases under tmp/spellcheck-release"
	@echo "  deploy          Package and deploy both services (REMOTE_TARGET=workstation)"
	@echo "  help            Show this help message"
	@echo "  Remote text: set LLM_REMOTE_ENABLED=true, LLM_REMOTE_URL (full /api/run URL), LLM_REMOTE_PROVIDER and LLM_REMOTE_MODEL in the consumer env"
	@echo "  Remote mode needs Python 3 only; install skips GPU dependencies"

bounce: ## Restart supervised app processes; fails while absent from the stack
	@sh ../../infrastructure/local-stack/bounce spellcheck

install:
	npm install
	s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" sh ../llm-client/install-python

install.js:
	npm install

install.python:
	python3 -m venv cli/.venv
	cli/.venv/bin/pip install --upgrade pip
	cli/.venv/bin/pip install -r cli/requirements.txt

install.model:
	s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" sh ./run-consumer --download

build:
	npm run build --if-present

start:
	nohup s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" npm start >start.log 2>&1 </dev/null & echo "started in background, pid $$! (logs: start.log)"

consumer:
	s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" sh ./run-consumer

package:
	sh scripts/package

deploy: package
	remote deploy harness spellcheck-consumer "$(RELEASE_DIR)/spellcheck-consumer" --to "$(REMOTE_TARGET)"
	remote deploy harness spellcheck "$(RELEASE_DIR)/spellcheck" --to "$(REMOTE_TARGET)"
