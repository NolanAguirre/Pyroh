.DEFAULT_GOAL := help
.PHONY: help install build start up down stop bounce

help:
	@printf '%s\n' \
		'install  Install dependencies without lifecycle scripts' \
		'build    Run the build script, if configured' \
		'start    Start Harness MCP on port 6020' \
		'up       Start the supervised Harness MCP service' \
		'down     Stop Harness MCP and keep the supervisor running' \
		'stop     Alias for down' \
		'bounce   Restart the supervised service and reread env' \
		'Uses harness and harness-mcp env-dir/default plus ENV_USER (or USER).'

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ harness-mcp

install:
	npm install --ignore-scripts

build:
	npm run build --if-present

start:
	../harness/scripts/run-with-env-dir ../harness/env-dir ../harness/scripts/run-with-env-dir ./env-dir ../../scripts/start-service sh ./start
