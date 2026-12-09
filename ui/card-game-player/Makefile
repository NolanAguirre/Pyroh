.DEFAULT_GOAL := help
.PHONY: help install build start

help:
	@echo "install   Install app dependencies"
	@echo "build     Build production assets in dist/"
	@echo "start     Start Vite in the foreground"
	@echo "help      Show this help message"

install:
	npm install --ignore-scripts

build:
	npm run build

start:
	s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}" npm start
