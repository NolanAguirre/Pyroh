.PHONY: install build start help

.PHONY: up down stop bounce

help:
	@echo "Available commands:"
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start     Record UTC launch time in .start and run in the foreground"
	@echo "  up        Start editor under the running supervisor"
	@echo "  down      Stop editor and leave the supervisor running"
	@echo "  stop      Alias for down"
	@echo "  bounce    Restart supervised editor and reload its environment"
	@echo "  help      Show this help message"
	@echo ""
	@echo "Env: EDITOR_ROOTS=name=/abs/path,name2=~/path  named roots selected with root=<name>"

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ editor

install:
	npm install

build:
	npm run build --if-present

start:
	@exec ./scripts/run-with-env-dir ./env-dir ../../scripts/start-service node src/server/index.js
