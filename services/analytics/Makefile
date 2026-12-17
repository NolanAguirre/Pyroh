.PHONY: help install build start sync backfill

URL ?= http://localhost:6006

.PHONY: up down stop bounce

help:
	@echo "Available commands:"
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start     Record the UTC start time in .start and run in the foreground"
	@echo "  up        Start analytics under the running supervisor"
	@echo "  down      Stop analytics and leave the supervisor running"
	@echo "  stop      Same as down"
	@echo "  bounce    Restart supervised analytics with the configured environment"
	@echo "  sync      Rescan sessions and compute stale metrics (SESSION=<id> for one)"
	@echo "  backfill  Recompute stale results for a metric (METRIC=<name>, FORCE=1 for all)"
	@echo "  help      Show this help message"

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ analytics

install:
	npm install

build:
	npm run build --if-present

start:
	@exec ./scripts/run-with-env-dir ./env-dir ../../scripts/start-service npm start

sync:
	curl -fsS -X POST -H 'Content-Type: application/json' \
		-d '{"sessionId":$(if $(SESSION),"$(SESSION)",null)}' $(URL)/sync
	@echo

backfill:
	@test -n "$(METRIC)" || { echo "usage: make backfill METRIC=<name> [FORCE=1]" >&2; exit 2; }
	curl -fsS -X POST -H 'Content-Type: application/json' \
		-d '{"force":$(if $(FORCE),true,false)}' $(URL)/metrics/$(METRIC)/backfill
	@echo
