.DEFAULT_GOAL := help
.PHONY: help install start

help:
	@printf '%s\n' '  install  Install dependencies without lifecycle scripts' '  start    Start the service with layered env-dir settings' '  help     Show this help' 'Requires Node.js 22+, s6-envdir, PostgreSQL 14, and db/card-game-creator.' 'GET /healthz checks database readiness.' 'Default address: 127.0.0.1:6021. DATABASE_URL is required.'

install:
	npm install --ignore-scripts

start:
	s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" npm start
