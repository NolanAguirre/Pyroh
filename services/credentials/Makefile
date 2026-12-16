.DEFAULT_GOAL := help
.PHONY: help install start bounce

help:
	@echo 'help     Show credential service commands'
	@echo 'install  Install Node.js 22+ dependencies'
	@echo 'start    Run in the foreground on the private runtime/credentials.sock socket'
	@echo 'bounce   Restart only credentials under the running local supervisor'
	@echo 'Loads env-dir/default then env-dir/$$ENV_USER (defaults to $$USER).'
	@echo 'PGHOST, PGPORT, PGDATABASE, PGUSER and external pgpass bootstrap the database connection.'
	@echo 'The login must be able to SET ROLE harness_credentials_store. Prefer a dedicated member login.'
	@echo 'Set CREDENTIALS_KEY_DIR to an absolute private directory for externally provisioned keys.'
	@echo 'See make infrastructure.credentials.help at the root for key handling and restore.'

install:
	npm install --ignore-scripts --no-audit --no-fund

start:
	@umask 077 && ulimit -c 0 && exec s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" node index.js

bounce:
	@sh ../../infrastructure/local-stack/bounce credentials
