.PHONY: help setup install dev build lint preview

help: ## Show this help
	@grep -E '^[a-zA-Z_.-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-16s %s\n", $$1, $$2}'

setup: ## Prepare the shared component-library sources and dependencies
	@if [ ! -d "../../component-library" ]; then \
		git clone --depth 1 https://github.com/NolanAguirre/component-library.git "../../../component-library"; \
	fi
	cd ../../component-library && npm install

install: setup ## Install dependencies
	npm install

dev: ## Start the Vite dev server
	./scripts/run-with-env-dir ./env-dir npm run dev

build: ## Build the production bundle
	npm run build

lint: ## Lint the source
	npm run lint

preview: ## Preview the production build
	./scripts/run-with-env-dir ./env-dir npm run preview
