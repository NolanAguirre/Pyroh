.DEFAULT_GOAL := help
.PHONY: help install start bounce

help:
	@echo 'install  Install Node dependencies'
	@echo 'start    Start the FAL proxy in the foreground'
	@echo 'bounce   Restart the registered FAL service through the existing supervisor'
	@echo 'Requires Node.js 22+. HOST/PORT default to localhost:6022.'
	@echo 'Set FAL_API_KEY in your private env-dir overlay. FAL_KEY is a fallback.'
	@echo 'GET /healthz reports credential configuration without contacting FAL.'
	@echo 'GET/POST/PUT /api/proxy uses x-fal-target-url for sync and queue requests.'
	@echo 'SDK: fal.config({ proxyUrl: "/api/proxy" }) behind a same-origin route.'
	@echo 'Targets: HTTPS fal.ai/fal.run and their subdomains, port 443 only. Redirects are returned, never followed.'
	@echo 'Bodies: uncompressed UTF-8 application/json, maximum 32 MiB, forwarded unchanged. GET has no body.'
	@echo 'Responses stream with upstream status and headers except transport headers, length, encoding, and cookies.'
	@echo 'Caller headers are limited to Accept and supported FAL platform headers. Credentials stay on this service.'
	@echo 'No caller authentication, CORS, binary uploads, or WebSocket proxy. Keep the service local or behind authenticated routing.'

install:
	npm install

start:
	s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" npm start

bounce:
	@sh ../../infrastructure/local-stack/bounce fal
