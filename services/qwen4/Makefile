.DEFAULT_GOAL := help
.PHONY: help install install.js install.python install.quant install.model build start consumer package deploy

REMOTE_TARGET ?= workstation
RELEASE_DIR := $(abspath ../../tmp/qwen4-release)
SERVICE_ENV = s6-envdir ./env-dir/default s6-envdir -I "./env-dir/$${ENV_USER:-$$USER}"

help:
	@printf '%s\n' \
	  'install         Install Node dependencies only' \
	  'install.python  Install the worker venv on the inference host (Python 3.11+, CUDA)' \
	  'install.quant   Install optional bitsandbytes for LLM_QUANT=4bit or 8bit' \
	  'install.model   Explicitly download Qwen/Qwen4-35B-A3B on the inference host' \
	  'build           No build is required' \
	  'start           Run the Node API in the foreground on port 6021' \
	  'consumer        Run the Python consumer in the foreground' \
	  'package         Write separate API and worker artifacts under tmp/qwen4-release' \
	  'deploy          Package and deploy both artifacts (REMOTE_TARGET=workstation)' \
	  'The service is absent from the local stack and never starts automatically.' \
	  'POST /v1/responses requires background:true; GET /v1/responses/:id retrieves.' \
	  'GET /v1/models and GET /healthz are also available; health is API liveness only.' \
	  'Text only: no streaming, tools, images, conversations, cancellation or Chat Completions.' \
	  'Optional API_KEY enables bearer auth for all routes except health.' \
	  'API and consumer must share the same durable QUEUE_DIR, Unix group and environment limits.' \
	  'Default expiry: 900 seconds; retention: 86400 seconds after that deadline.' \
	  'Model loads are offline; missing weights fail the response. Each job unloads before GPU unlock.' \
	  'LLM_DTYPE=bfloat16, LLM_QUANT=none, LLM_DEVICE_MAP=auto are defaults.' \
	  'LLM_MAX_MEMORY is JSON, e.g. {"0":"24GiB","cpu":"64GiB"}; empty means automatic.' \
	  'LLM_OFFLOAD_DIR optionally enables disk offload. Tune memory and quantization for the host.' \
	  'MODEL_REVISION pins model/tokenizer code; Transformers is pinned in cli/requirements.txt.' \
	  'Packaged worker: run ./install, then ./install-model explicitly before starting it.' \
	  'Packaged Python defaults to /var/service-dir/harness-qwen4-consumer/venv/bin/python3.'

install: install.js

install.js:
	npm ci --omit=dev

install.python:
	sh scripts/install-python

install.quant:
	cli/.venv/bin/python3 -m pip install -r cli/requirements-quant.txt

install.model:
	$(SERVICE_ENV) sh ./run-consumer --download

build:
	@printf '%s\n' 'qwen4 runs directly; no build required'

start:
	$(SERVICE_ENV) sh ./run

consumer:
	$(SERVICE_ENV) sh ./run-consumer

package:
	sh scripts/package "$(RELEASE_DIR)"

deploy: package
	remote deploy harness qwen4-consumer "$(RELEASE_DIR)/qwen4-consumer" --to "$(REMOTE_TARGET)"
	remote deploy harness qwen4 "$(RELEASE_DIR)/qwen4" --to "$(REMOTE_TARGET)"
