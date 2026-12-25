.PHONY: help install start up down stop bounce

help:
	@echo "  help      Show RelayLLM commands"
	@echo "  install   Install dependencies"
	@echo "  start     Run RelayLLM on localhost:6027 (set RELAYLLM_API_KEY in the service environment)"
	@echo "  up        Start RelayLLM under the active local supervisor"
	@echo "  down      Stop RelayLLM and keep the supervisor running"
	@echo "  stop      Alias for down"
	@echo "  bounce    Restart supervised RelayLLM with its configured environment"

install:
	npm install

start:
	sh scripts/start

up:
	sh ../../infrastructure/local-stack/service up relayllm

down:
	sh ../../infrastructure/local-stack/service down relayllm

stop: down

bounce:
	sh ../../infrastructure/local-stack/service bounce relayllm
