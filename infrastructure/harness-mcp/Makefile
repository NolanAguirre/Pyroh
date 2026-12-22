.DEFAULT_GOAL := help
.PHONY: help install start up down stop bounce

help:
	@printf '%s\n' 'install  Install the Harness MCP dependencies' 'start    Run the service in the foreground' 'up       Start the service under the running local-stack supervisor' 'down     Stop the supervised service' 'stop     Alias for down' 'bounce   Restart the supervised service and reread env'

install start up down stop bounce:
	$(MAKE) -C ../../services/harness-mcp $@
