.DEFAULT_GOAL := help
.PHONY: help install build test start up down stop bounce
SERVICE_ENV = s6-envdir -I ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}"

help:
	@echo 'install/build  Build dist/file-watcher with Go 1.22 or newer'
	@echo 'test           Run the Go tests'
	@echo 'start          Build and run in the foreground from services/file-watcher'
	@echo 'up             Start the registered watcher under s6'
	@echo 'down/stop      Stop only the supervised watcher'
	@echo 'bounce         Restart the registered watcher and reload its environment'
	@echo 'State defaults to ../../.harness-data/file-watcher and the socket to api.sock inside it.'
	@echo 'Use absolute FILE_WATCHER_DATA_DIR and FILE_WATCHER_SOCKET overrides without trailing slashes.'
	@echo 'Keep the socket path in sync with Harness and Harness MCP. Optional overlays use env-dir/$${ENV_USER:-$$USER}.'

install: build

build:
	@mkdir -p dist
	go build -o dist/file-watcher .

test:
	go test ./...

start: build
	$(SERVICE_ENV) ../../scripts/start-service ./dist/file-watcher

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ file-watcher
