.PHONY: install build start stop-host host help

.PHONY: up down stop bounce

help:
	@echo "Available commands:"
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start     Record the UTC start time in .start and run the API in the foreground"
	@echo "  up        Start the supervised API"
	@echo "  down      Stop the supervised API and keep the supervisor, pty host and shells running"
	@echo "  stop      Same as down"
	@echo "  bounce    Restart the supervised API with fresh env-dir settings and keep shells running"
	@echo "  stop-host Stop the pty host (kills all shells)"
	@echo "  host      Run the pty host in the foreground for debugging"
	@echo "  help      Show this help message"

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ terminal

install:
	npm install

build:
	npm run build --if-present

start:
	exec ./scripts/run-with-env-dir ./env-dir ../../scripts/start-service node src/server/index.js

stop-host:
	./scripts/run-with-env-dir ./env-dir node src/ptyHost/stop.js

host:
	./scripts/run-with-env-dir ./env-dir node src/ptyHost/index.js --foreground
