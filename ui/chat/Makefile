.DEFAULT_GOAL := help
.PHONY: help install build start

CL_DIR = ../../component-library

help:
	@echo "install   Install app and component-library dependencies"
	@echo "build     Build production assets in dist/"
	@echo "start     Start the Chat UI with Vite in the foreground"
	@echo "help      Show this help message"

install:
	$(MAKE) -C $(CL_DIR) install
	npm install

build:
	npm run build

start:
	s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" npm start
