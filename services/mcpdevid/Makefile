.PHONY: install build start import reclaim help

.PHONY: bounce

help:
	@printf '%s\n' '  bounce    Restart supervised app processes; reread configured env'
	@echo "Available commands:"
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start     Start the service in the foreground"
	@echo "  import    Import dev ids from repos (REPOS=\"~/a ~/b\")"
	@echo "  reclaim   Free unused prefetched ids older than 24h (REPOS=\"~/a ~/b\")"
	@echo "  help      Show this help message"

bounce: ## Restart supervised app processes; reread configured env
	@sh ../../infrastructure/local-stack/bounce mcpdevid

install:
	npm install

build:
	npm run build --if-present

start:
	s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" npm start

import:
	@if [ -z "$(REPOS)" ]; then echo 'usage: make import REPOS="~/a ~/b"' >&2; exit 1; fi
	s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" node scripts/import.js $(REPOS)

reclaim:
	@if [ -z "$(REPOS)" ]; then echo 'usage: make reclaim REPOS="~/a ~/b"' >&2; exit 1; fi
	s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" node scripts/reclaim.js $(REPOS)
