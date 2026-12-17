.PHONY: help start stop-local reload status test render
.PHONY: up down stop bounce

# Prefix nginx uses for relative paths (logs, tmp, pid) in nginx.conf.
PREFIX := $(CURDIR)
NGINX := nginx -p "$(PREFIX)" -c nginx.conf
# Fedora opens /var/log/nginx/error.log before reading our rootless config.
ifneq ($(wildcard /etc/fedora-release),)
NGINX += -e stderr
endif

help:
	@printf '%s\n' \
		'  help         Show this help' \
		'  start        Validate and run nginx in the foreground' \
		'  up           Start nginx under the running supervisor' \
		'  down         Stop supervised nginx and keep the stack running' \
		'  stop         Same as down' \
		'  bounce       Restart supervised nginx' \
		'  stop-local   Gracefully quit an independently started nginx' \
		'  reload       Render and reload the nginx config' \
		'  status       Show whether nginx is running' \
		'  test         Render and validate the nginx config' \
		'  render       Render machines.json into machines.conf and machines.public.json'

render: ## Render machines.json into machines.conf and machines.public.json
	node render-machines.js

test: render ## Validate the nginx config
	mkdir -p logs tmp
	$(NGINX) -t

start: render
	@exec sh ./start $(NGINX)

up down stop bounce:
	@exec sh ../../infrastructure/local-stack/service $@ nginx

stop-local:
	$(NGINX) -s quit

reload: render ## Reload the nginx config
	$(NGINX) -s reload

status: ## Show whether nginx is running
	@if [ -f nginx.pid ] && kill -0 `cat nginx.pid` 2>/dev/null; then \
		echo "nginx running (pid `cat nginx.pid`)"; \
	else \
		echo "nginx not running"; \
	fi
