.DEFAULT_GOAL := help
.PHONY: help https https.disable

HTTPS_PORT ?= 6443
export HTTPS_PORT

help: ## Show HTTPS setup requirements and commands
	@sh ./https help

https: ## Install local CA trust and generate HTTPS settings without reloading nginx
	@sh ./https enable

https.disable: ## Remove only the generated listener; retain certificates and CA trust
	@sh ./https disable
