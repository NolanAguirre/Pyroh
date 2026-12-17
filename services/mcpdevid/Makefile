.PHONY: install build start import reclaim help

.PHONY: up down stop bounce

help:
	@echo "Available commands:"
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start     Record the UTC start time in .start and run in the foreground"
	@echo "  up        Start supervised app processes"
	@echo "  down      Stop app processes and leave the supervisor running"
	@echo "  stop      Alias for down"
	@echo "  bounce    Restart supervised app processes and reload configured env"
	@echo "  import    Import dev ids from repos (REPOS=\"~/a ~/b\")"
	@echo "  reclaim   Free unused prefetched ids older than 24h (REPOS=\"~/a ~/b\")"
	@echo "  help      Show this help message"

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ mcpdevid

install:
	npm install

build:
	npm run build --if-present

start:
	exec s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" ../../scripts/start-service npm start

import:
	@if [ -z "$(REPOS)" ]; then echo 'usage: make import REPOS="~/a ~/b"' >&2; exit 1; fi
	s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" node scripts/import.js $(REPOS)

reclaim:
	@if [ -z "$(REPOS)" ]; then echo 'usage: make reclaim REPOS="~/a ~/b"' >&2; exit 1; fi
	s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" node scripts/reclaim.js $(REPOS)
