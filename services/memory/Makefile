.PHONY: install build start help

.PHONY: up down stop bounce

help:
	@echo "Available commands:"
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start     Record the UTC start time in .start and run memory in the foreground"
	@echo "  up        Start memory under the running supervisor"
	@echo "  down      Stop memory and leave the supervisor running"
	@echo "  stop      Same as down"
	@echo "  bounce    Restart supervised memory and reload its environment"
	@echo "  help      Show this help message"

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ memory

install:
	npm install

build:
	npm run build --if-present

start:
	@exec sh scripts/start
