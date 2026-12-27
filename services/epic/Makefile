.DEFAULT_GOAL := help
.PHONY: help install up down stop bounce

help:
	@printf '%s\n' \
		'Epic preparation and blocker review run in harness and harness-mcp.' \
		'install  Install both services and their shared dependencies' \
		'up       Start both services under the running supervisor' \
		'down     Stop both services and leave the supervisor running' \
		'stop     Alias for down' \
		'bounce   Restart both supervised services and reload their environments'

install:
	$(MAKE) -C ../harness install
	$(MAKE) -C ../harness-mcp install

up bounce:
	$(MAKE) -C ../harness-mcp $@
	$(MAKE) -C ../harness $@

down stop:
	$(MAKE) -C ../harness $@
	$(MAKE) -C ../harness-mcp $@
