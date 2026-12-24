.DEFAULT_GOAL := help
.PHONY: help install prepare build dev start

ENV_DIR ?= ./env-dir
RUN_WITH_ENV = ./scripts/run-with-env-dir "$(ENV_DIR)"

.PHONY: up down stop bounce

help:
	@echo 'install  Install locked API dependencies'
	@echo 'prepare  Install locked API dependencies when missing or outdated'
	@echo 'build    Run the build script, if configured'
	@echo 'dev      Start the API on loopback (PORT defaults to 6011)'
	@echo 'start    Record UTC launch time in .start and run the API on loopback (PORT defaults to 6011)'
	@echo 'up       Start supervised Kanban processes'
	@echo 'down     Stop Kanban processes and leave the supervisor running'
	@echo 'stop     Alias for down'
	@echo 'bounce   Restart supervised Kanban processes and reload the configured environment'
	@echo 'Loads ENV_DIR/default then ENV_DIR/$$ENV_USER (defaults to $$USER).'
	@echo 'DATABASE_URL must point at the database configured in db/kanban/env-dir; deploy it before starting.'
	@echo 'dev and start prepare dependencies before launching the API.'
	@echo 'ATTACHMENT_DIR defaults to $$HOME/.harness/kanban; keep it on persistent disk.'
	@echo 'ATTACHMENT_MAX_BYTES defaults to 104857600 (100 MiB), at most 1073741824 (1 GiB).'
	@echo 'Upload links expire after 10 minutes; unfinished attachments are removed after 24 hours.'
	@echo 'Integrations load harness.js, or the absolute path in KANBAN_CONFIG_PATH from ENV_DIR.'
	@echo 'Linear is included by default; set linear.enabled: false in the config to opt out.'
	@echo 'Linear options: apiKey/accessToken, teamId, boards, stateMap; missing credentials leave it inactive.'
	@echo 'Trello needs TRELLO_API_KEY and a read/write TRELLO_TOKEN or trello.apiKey and trello.token.'
	@echo 'Every 60 seconds (trello.pollSeconds) all accessible open boards pair by name with workspace or independent boards.'
	@echo 'Missing boards are created as independent boards. Missing Trello lists become Kanban columns.'
	@echo 'TRELLO_BOARDS or trello.boards optionally overrides automatic matches.'
	@echo 'Example TRELLO_BOARDS={"<local board UUID>":{"boardId":"<Trello board ID>","listMap":{"To do":"Inbox"}}}'
	@echo 'Use column and list IDs or unique names in listMap. See harness.js for multiple boards.'
	@echo 'Tasks sync both ways, including existing tasks, titles, descriptions and moves between paired lists and boards.'
	@echo 'End a Trello comment with a Harness epic UUID on its own line to link an imported task.'
	@echo 'Plugins receive at-least-once events: make remote writes idempotent and checkpoint local mappings/state.'
	@echo 'Each plugin replays the baseline and journal in order; failures retry with backoff capped at 60 seconds.'
	@echo 'Handlers must honor their AbortSignal for shutdown; pending events replay after restart.'

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ kanban

install:
	npm ci

prepare: node_modules/.package-lock.json

node_modules/.package-lock.json: package.json package-lock.json
	$(MAKE) install

build:
	npm run build --if-present

dev: prepare
	$(RUN_WITH_ENV) npm run dev

start: prepare
	exec $(RUN_WITH_ENV) ../../scripts/start-service node index.js
