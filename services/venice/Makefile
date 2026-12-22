.PHONY: install start up down stop bounce help

help:
	@echo "  install   Install dependencies"
	@echo "  start     Run Venice locally (requests require VENICE_API_KEY)"
	@echo "  up        Start Venice under the active local supervisor"
	@echo "  down      Stop Venice and keep the supervisor running"
	@echo "  stop      Alias for down"
	@echo "  bounce    Restart Venice under the active local supervisor"

install:
	npm install

start:
	sh scripts/start

up down stop bounce:
	sh ../../infrastructure/local-stack/service $@ venice
