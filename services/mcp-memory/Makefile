.PHONY: install build start help

.PHONY: up down stop bounce

help:
	@printf '%s\n' 'Available commands' \
		'  install   Install dependencies' \
		'  build     Run the build script, if configured' \
		'  start     Start the service in the foreground' \
		'  up        Start the supervised service' \
		'  down      Stop the service and leave the supervisor running' \
		'  stop      Same as down' \
		'  bounce    Restart the supervised service and reload its environment' \
		'  help      Show this help message'

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ mcp-memory

install:
	npm install

build:
	npm run build --if-present

start:
	exec s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" ../../scripts/start-service npm start
