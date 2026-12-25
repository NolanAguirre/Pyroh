.PHONY: help install start up down stop bounce

help:
	@echo "  install   Install dependencies"
	@echo "  start     Run RelayLLM on localhost:6027 (set RELAYLLM_API_KEY in the service environment)"
	@echo "  up        Start RelayLLM under the active local supervisor"
	@echo "  down      Stop RelayLLM and keep the supervisor running"
	@echo "  stop      Alias for down"
	@echo "  bounce    Restart RelayLLM under the active local supervisor"

install:
	npm install

start:
	sh scripts/start

up down stop bounce:
	sh ../../infrastructure/local-stack/service $@ relayllm
