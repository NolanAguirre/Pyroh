.PHONY: install install.js install.python install.model build start consumer package deploy help

REMOTE_TARGET ?= workstation
RELEASE_DIR := $(abspath ../../tmp/spellcheck-release)
SERVICE_ENV = s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}"

.PHONY: up down stop bounce

help:
	@echo "Available commands:"
	@echo "  install         Install the generation API and, in self-hosted mode, the GPU worker"
	@echo "  install.js      Install node dependencies only"
	@echo "  install.python  Install Python dependencies in self-hosted mode only"
	@echo "  install.model   Prefetch LLM_MODEL weights in self-hosted mode only"
	@echo "  build           Run the build script, if configured"
	@echo "  start           Run the generation API in the foreground and log to start.log"
	@echo "  consumer        Process queued generation jobs in self-hosted mode only"
	@echo "  up              Start supervised spellcheck processes"
	@echo "  down, stop      Stop spellcheck processes and keep the supervisor running"
	@echo "  bounce          Restart supervised spellcheck processes"
	@echo "  up, down, stop and bounce require supervision. Spellcheck has no local scan entry."
	@echo "  package         Package the generation API and GPU worker under tmp/spellcheck-release"
	@echo "  deploy          Package and deploy both services (REMOTE_TARGET=workstation)"
	@echo "  help            Show this help message"
	@echo "  For remote mode, set LLM_REMOTE_ENABLED=true, LLM_REMOTE_URL (full /api/run URL),"
	@echo "  LLM_REMOTE_PROVIDER and LLM_REMOTE_MODEL in the generation API environment."
	@echo "  Set LLM_REMOTE_ENABLED=true for installs and any separately supervised consumer."

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ spellcheck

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
	@exec $(SERVICE_ENV) ../../scripts/start-service npm start >start.log 2>&1

consumer:
	$(SERVICE_ENV) sh ./run-consumer

package:
	sh scripts/package

deploy: package
	remote deploy harness spellcheck-consumer "$(RELEASE_DIR)/spellcheck-consumer" --to "$(REMOTE_TARGET)"
	remote deploy harness spellcheck "$(RELEASE_DIR)/spellcheck" --to "$(REMOTE_TARGET)"
