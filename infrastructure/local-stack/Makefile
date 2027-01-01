.DEFAULT_GOAL := help
.PHONY: help start up down restart stop

help:
	@echo 'start   Prepare and run the active harness stack under foreground s6'
	@echo '        Ctrl+C stops the stack, terminal host, and shells'
	@echo '        Requires the full s6 suite and installed application dependencies'
	@echo 'up      Request service startup under a running supervisor; does not wait for readiness'
	@echo 'down    Stop services and wait up to 25 seconds; leave the supervisor and terminal host running'
	@echo 'restart Stop and start one service; requires SERVICE=<scan-entry>'
	@echo '        SERVICE=services.<name>.start, services.categorizer.consumer, ui.harness.dev, or ui.analytics.start'
	@echo '        File watcher uses SERVICE=services.file-watcher.start and requires Go 1.22+ on PATH'
	@echo '        Kokoro: SERVICE=services.kokoro.start (API) or services.kokoro.consumer (Python queue)'
	@echo '        WaveNet: SERVICE=services.wavenet.start; voice exposes cloud routes only with WAVENET_ENABLED=true'
	@echo '        Piper starts with the stack as the fallback for local and cloud speech'
	@echo '        Default: all active scan entries; spellcheck is not part of this stack'
	@echo 'stop    Stop the entire supervisor and terminal host; wait up to 45 seconds'
	@echo '        Output appends to each component target.log: start.log, consumer.log, or dev.log'
	@echo '        Existing environment overlays, ports, and application logs remain in use'

start:
	@exec sh ./start "$(MAKE)"

up:
	@exec sh ./up "$(SERVICE)"

down:
	@exec sh ./down "$(SERVICE)"

restart:
	@exec sh ./restart "$(SERVICE)"

stop:
	@exec sh ./stop "$(SERVICE)"
