.DEFAULT_GOAL := help
.PHONY: install build start help

.PHONY: up down stop bounce

help:
	@echo "Available commands:"
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start     Start the service in the foreground"
	@echo "  up        Start the supervised notepad service"
	@echo "  down      Stop notepad and keep the supervisor running"
	@echo "  stop      Same as down"
	@echo "  bounce    Restart supervised notepad processes and reload the environment"
	@echo "  help      Show this help message"

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ notepad

install:
	npm install

build:
	npm run build --if-present

start:
	exec s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" ../../scripts/start-service npm start
