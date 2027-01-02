.DEFAULT_GOAL := help
.PHONY: help install build start up down stop bounce

help:
	@printf '%s\n' \
		'File tree uploads run in the Editor service. These commands affect all of Editor.' \
		'install  Install Editor dependencies' \
		'build    Run the Editor build if configured' \
		'start    Run Editor in the foreground' \
		'up       Start Editor under the running supervisor' \
		'down     Stop Editor and leave the supervisor running' \
		'stop     Alias for down' \
		'bounce   Restart supervised Editor and reload its environment'

install build start up down stop bounce:
	$(MAKE) -C ../editor $@
