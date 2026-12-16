.PHONY: help run install-cron

# Keep dollar signs literal in settings passed on the make command line.
ifneq ($(origin VOICE_CACHE_PRUNE_CRON),undefined)
override export VOICE_CACHE_PRUNE_CRON := $(value VOICE_CACHE_PRUNE_CRON)
endif
ifneq ($(origin VOICE_CACHE_DIR),undefined)
override export VOICE_CACHE_DIR := $(value VOICE_CACHE_DIR)
endif
ifneq ($(origin VOICE_CACHE_MAX_AGE_DAYS),undefined)
override export VOICE_CACHE_MAX_AGE_DAYS := $(value VOICE_CACHE_MAX_AGE_DAYS)
endif

help:
	@echo 'make help          Show available commands'
	@echo 'make run           Prune once without changing cron'
	@echo 'make install-cron  Install or replace the current user cron job for make run'
	@echo '  VOICE_CACHE_PRUNE_CRON    Five numeric fields, default "0 3 * * *" (daily at 03:00 cron time)'
	@echo '                            Use numbers, *, lists, ranges and steps'
	@echo '  VOICE_CACHE_DIR           Default ~/.harness/voice-cache'
	@echo '                            Relative paths start at services/voice for cron and here for make run'
	@echo '  VOICE_CACHE_MAX_AGE_DAYS  Remove files strictly older than this many days (positive, fractions allowed, default 30)'
	@echo 'Run make install-cron again to capture changed settings'

run:
	node index.js

install-cron:
	@./scripts/install-cron
