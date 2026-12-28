.PHONY: help install build start up down stop bounce

help:
	@printf '%s\n' 'Memory MCP for transcript extraction and session-gated direct saves' \
		'' \
		'  install   Install dependencies' \
		'  build     Run the build script, if configured' \
		'  start     Start the service in the foreground' \
		'  up        Start the supervised service' \
		'  down      Stop the service and leave the supervisor running' \
		'  stop      Same as down' \
		'  bounce    Restart the supervised service and reload its environment' \
		'  help      Show this help message' \
		'' \
		'  HOST and PORT default to localhost and 6007.' \
		'  Use the same WRITE_DIR as services/memory for recall (default ~/.mcp-memory).' \
		'  Set HARNESS_MEMORY_MCP_URL in Harness to the local base URL, without /mcp.'

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ mcp-memory

install:
	npm install

build:
	npm run build --if-present

start:
	exec s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" ../../scripts/start-service npm start
