.PHONY: help setup install dev bounce build lint preview

help: ## Show this help
	@echo "setup     Prepare the shared component-library sources and dependencies"
	@echo "install   Install dependencies"
	@echo "dev       Start the Vite dev server"
	@echo "bounce    Restart only the supervised harness UI dev server"
	@echo "build     Build the production bundle"
	@echo "lint      Lint the source"
	@echo "preview   Preview the production build"
	@echo "help      Show this help"

setup: ## Prepare the shared component-library sources and dependencies
	@if [ ! -d "../../component-library" ]; then \
		git clone --depth 1 https://github.com/NolanAguirre/component-library.git "../../../component-library"; \
	fi
	cd ../../component-library && npm install

install: setup ## Install dependencies
	npm install

dev: ## Start the Vite dev server
	./scripts/run-with-env-dir ./env-dir npm run dev

bounce:
	@exec sh ../../infrastructure/local-stack/service bounce ui.harness.dev

build: ## Build the production bundle
	npm run build

lint: ## Lint the source
	npm run lint

preview: ## Preview the production build
	./scripts/run-with-env-dir ./env-dir npm run preview
