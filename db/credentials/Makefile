.DEFAULT_GOAL := help
.PHONY: help deploy

help:
	@echo 'help    Show credentials database commands'
	@echo 'deploy  Create credentials if absent on the shared local PostgreSQL 14 server and deploy with Sqitch'
	@echo 'Uses postgres@localhost:5432 and external libpq authentication. Forward-only migrations.'

deploy:
	@psql -X -w -v ON_ERROR_STOP=1 -d postgresql://postgres@localhost:5432/postgres -f create.sql
	sqitch deploy --target local
