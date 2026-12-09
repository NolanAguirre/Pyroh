.DEFAULT_GOAL := help
.PHONY: help init deploy status

help:
	@printf '%s\n' 'Database: card_game_creator (PostgreSQL 14, postgres@localhost:5432)' '  init    Create the database on the existing server (fails if present)' '  deploy  Deploy pending Sqitch changes without verification' '  status  Show Sqitch deployment status' '  help    Show this help' 'Requires Sqitch PostgreSQL support and PostgreSQL 14 client/server tools.' 'Configure credentials outside this repository, for example with .pgpass.' 'Migrations are forward-only. Revert and verify scripts remain empty.'

init:
	createdb --maintenance-db='postgresql://postgres@localhost:5432/postgres' card_game_creator

deploy:
	sqitch deploy --target local --no-verify

status:
	sqitch status --target local
