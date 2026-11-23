.DEFAULT_GOAL := help
.PHONY: install build start help

help:
	@echo "Available commands:"
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start     Start the voice API in the foreground"
	@echo "  help      Show this help message"
	@printf '%s\n' '  Dictation: set OPENAI_API_KEY in the service environment or env-dir/$${ENV_USER:-$$USER}/OPENAI_API_KEY, then restart.'
	@printf '%s\n' '  Do not add an empty default OPENAI_API_KEY file: env-dir files override inherited values.'
	@printf '%s\n' '  Optional model: env-dir/$${ENV_USER:-$$USER}/VOICE_TRANSCRIPTION_MODEL (default: gpt-transcribe).'

install:
	npm install

build:
	npm run build --if-present

start:
	./scripts/run-with-env-dir ./env-dir npm start

