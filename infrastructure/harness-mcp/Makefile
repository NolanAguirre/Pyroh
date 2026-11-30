.DEFAULT_GOAL := help
.PHONY: help install start up down bounce

help:
	@printf '%s\n' 'install  Install the Harness MCP dependencies' 'start    Run the service in the foreground' 'up       Start the service under the running local-stack supervisor' 'down     Stop the supervised service' 'bounce   Restart the supervised service and reread env'

install start bounce:
	$(MAKE) -C ../../services/harness-mcp $@

up down:
	$(MAKE) -C ../local-stack $@ SERVICE=services.harness-mcp.start
