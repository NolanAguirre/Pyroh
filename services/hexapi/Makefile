.PHONY: help install start up down stop bounce

help:
	@echo "  install   Install dependencies"
	@echo "  start     Run HEX on localhost:6026 (set HEX_API_KEY in the service environment)"
	@echo "  up        Start HEX under the active local supervisor"
	@echo "  down      Stop HEX and keep the supervisor running"
	@echo "  stop      Alias for down"
	@echo "  bounce    Restart HEX under the active local supervisor"

install:
	npm install

start:
	sh scripts/start

up down stop bounce:
	sh ../../infrastructure/local-stack/service $@ hexapi
