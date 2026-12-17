.PHONY: install build start help

.PHONY: up down stop bounce

help:
	@echo "Available commands:"
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start     Start the service in the foreground"
	@echo "  up        Start Git under the running supervisor"
	@echo "  down      Stop Git and leave the supervisor running"
	@echo "  stop      Alias for down"
	@echo "  bounce    Restart supervised Git and reload its environment"
	@echo "  help      Show this help message"

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ git

install:
	npm install

build:
	npm run build --if-present

start:
	./scripts/run-with-env-dir ./env-dir ../../scripts/start-service node src/server/index.js
