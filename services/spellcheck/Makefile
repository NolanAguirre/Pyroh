.PHONY: install install.js install.python install.model build start consumer package deploy help

REMOTE_TARGET ?= workstation
RELEASE_DIR := $(abspath ../../tmp/spellcheck-release)
SERVICE_ENV = s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}"

.PHONY: bounce

help:
	@printf '%s\n' '  bounce    Restart supervised app processes; fails while absent from the stack'
	@echo "Available commands:"
	@echo "  install         Install Node dependencies and, in self-hosted mode, the Python worker"
	@echo "  install.js      Install node dependencies only"
	@echo "  install.python  Install Python dependencies in self-hosted mode only"
	@echo "  install.model   Prefetch LLM_MODEL weights in self-hosted mode only"
	@echo "  build           Run the build script, if configured"
	@echo "  start           Start the service in the background"
	@echo "  consumer        Drain the filesystem queue in self-hosted mode only"
	@echo "  package         Package API and consumer releases under tmp/spellcheck-release"
	@echo "  deploy          Package and deploy both services (REMOTE_TARGET=workstation)"
	@echo "  help            Show this help message"
	@echo "  For remote mode, set LLM_REMOTE_ENABLED=true, LLM_REMOTE_URL (full /api/run URL),"
	@echo "  LLM_REMOTE_PROVIDER and LLM_REMOTE_MODEL in the spellcheck API environment."
	@echo "  Set LLM_REMOTE_ENABLED=true for installs and any separately supervised consumer."

bounce: ## Restart supervised app processes; fails while absent from the stack
	@sh ../../infrastructure/local-stack/bounce spellcheck

install: install.js install.python

install.js:
	npm install

install.python:
	$(SERVICE_ENV) sh ./run-consumer --install-python

install.model:
	$(SERVICE_ENV) sh ./run-consumer --download

build:
	npm run build --if-present

start:
	nohup $(SERVICE_ENV) npm start >start.log 2>&1 </dev/null & echo "started in background, pid $$! (logs: start.log)"

consumer:
	$(SERVICE_ENV) sh ./run-consumer

package:
	sh scripts/package

deploy: package
	remote deploy harness spellcheck-consumer "$(RELEASE_DIR)/spellcheck-consumer" --to "$(REMOTE_TARGET)"
	remote deploy harness spellcheck "$(RELEASE_DIR)/spellcheck" --to "$(REMOTE_TARGET)"
