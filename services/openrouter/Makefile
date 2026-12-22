.PHONY: install build release start up down stop bounce help

help:
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  release   Package OpenRouter locally under the repository's .release/ directory"
	@echo "  start     Run OpenRouter locally (requires OPENROUTER_API_KEY for requests)"
	@echo "  up        Start OpenRouter under the active local supervisor"
	@echo "  down      Stop OpenRouter and keep the supervisor running"
	@echo "  stop      Alias for down"
	@echo "  bounce    Restart OpenRouter under the active local supervisor"
	@echo "  POST /api/deepseek/v4 accepts prompt or messages and optional temperature and max_tokens"

install:
	npm install

build:
	npm run build --if-present

release:
	@sh scripts/package

start:
	sh scripts/start

up down stop bounce:
	sh ../../infrastructure/local-stack/service $@ openrouter
