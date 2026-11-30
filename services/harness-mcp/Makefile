.DEFAULT_GOAL := help
.PHONY: help install start bounce

help:
	@printf '%s\n' 'install  Install dependencies without lifecycle scripts' 'start    Start Harness MCP on port 6020' 'bounce   Restart the supervised service and reread env'

install:
	npm install --ignore-scripts

start:
	s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" npm start

bounce:
	@sh ../../infrastructure/local-stack/bounce harness-mcp
