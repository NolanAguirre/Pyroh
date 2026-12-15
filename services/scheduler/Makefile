.DEFAULT_GOAL := help
.PHONY: help install start consumer bounce
SERVICE_ENV = s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}"

help:
	@echo 'install   Install Node dependencies'
	@echo 'start     Serve the read-only jobs API on port 6023'
	@echo 'consumer  Check due programs once and exit at the next poll boundary for s6 to restart'
	@echo 'bounce    Restart the supervised API and consumer after changing jobs or env'
	@echo 'Register trusted commands in jobs.js. Keep secrets in private env-dir files, out of arguments.'
	@echo 'POLL_MINUTES defaults to 60. Child programs run from services/scheduler.'

install:
	npm install

start:
	$(SERVICE_ENV) node index.js

consumer:
	@mkdir -p .harness-data
	$(SERVICE_ENV) s6-setlock -n .harness-data/consumer.lock node consumer.js

bounce:
	@sh ../../infrastructure/local-stack/bounce scheduler
