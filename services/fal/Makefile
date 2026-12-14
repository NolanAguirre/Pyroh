.DEFAULT_GOAL := help
.PHONY: help install start bounce

help:
	@echo 'install  Install Node dependencies'
	@echo 'start    Start the FAL API, proxy, and MCP in the foreground'
	@echo 'bounce   Restart the registered FAL service through the existing supervisor'
	@echo 'Requires Node.js 22+. HOST/PORT default to localhost:6022.'
	@echo 'Set FAL_API_KEY in your private env-dir overlay. FAL_KEY is a fallback.'
	@echo 'GET /healthz reports credential configuration without contacting FAL.'
	@echo 'POST /mcp is the stateless HTTP MCP endpoint: http://localhost:6022/mcp.'
	@echo 'MCP tools: search_models, get_model_schema, generate_image, get_image_generation.'
	@echo 'Harness: select fal for a session or include service fal through mcp_include.'
	@echo 'GET /api/models accepts q, category, cursor, and limit for model discovery.'
	@echo 'Follow next_cursor with the same filters to retrieve additional catalog pages.'
	@echo 'GET /api/models/schema?model=fal-ai/flux/dev returns model metadata and its OpenAPI schema.'
	@echo 'POST /api/images accepts {"model":"fal-ai/flux/dev","input":{"prompt":"A mountain lake"}}.'
	@echo 'MCP generate_image accepts the same model and input. Each submission creates a billable job.'
	@echo 'Use get_model_schema before generation; input fields and image-edit URL parameters depend on the model.'
	@echo 'GET /api/images/status?model=MODEL&request_id=ID returns progress or the completed result.'
	@echo 'MCP get_image_generation accepts model and request_id. Check this job instead of submitting again.'
	@echo 'Generation responses normalize model, request_id, status, and images; unfamiliar results retain raw output.'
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
