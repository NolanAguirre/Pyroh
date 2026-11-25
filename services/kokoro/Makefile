.DEFAULT_GOAL := help
.PHONY: install build start help bounce install.model
PYTHON ?= python3
TORCH_BACKEND ?= cpu

help:
	@echo "Available commands:"
	@echo "  install   Install dependencies"
	@echo "  build     Run the build script, if configured"
	@echo "  start     Start the Node API and its persistent Python worker in the foreground"
	@echo "  install.js      Install node dependencies only"
	@echo "  install.python  Create cli/.venv and install pinned Python dependencies"
	@echo "  install.model   Cache Kokoro weights and bundled English voices without starting a server"
	@echo "  consumer        Run the worker's stdin/stdout protocol directly (normally owned by Node)"
	@echo "  bounce          Restart supervised Kokoro and its Python worker"
	@echo "  help      Show this help message"
	@printf '%s\n' '  Requires Python 3.10..3.12 with venv; use PYTHON=python3.12 if needed.'
	@printf '%s\n' '  CPU install (default): make install TORCH_BACKEND=cpu'
	@printf '%s\n' '  GTX 1080 / Linux x86_64: make install TORCH_BACKEND=cu126'
	@printf '%s\n' '  CUDA uses pinned PyTorch 2.14.1+cu126, with Pascal support and a CUDA 12.6-compatible NVIDIA driver.'
	@printf '%s\n' '  Set env-dir/$${ENV_USER:-$$USER}/KOKORO_DEVICE to cpu (default), cuda, or auto, then restart.'
	@printf '%s\n' '  Python packages include espeak-ng support and English spaCy data. Model download needs Hugging Face access.'
	@printf '%s\n' '  make install.model preloads the model and 11 English voices. Otherwise the worker fetches them on startup.'
	@printf '%s\n' '  HF_HOME may select the Hugging Face cache. Models stay loaded in RAM across requests.'
	@printf '%s\n' '  CUDA inference holds the generated GPU_LOCK_PATH; weights return to CPU before releasing it.'
	@printf '%s\n' '  KOKORO_CPU_THREADS defaults to 2. KOKORO_VOICE defaults to af_heart.'
	@printf '%s\n' '  KOKORO_TIMEOUT_MS defaults to 110000; KOKORO_STARTUP_TIMEOUT_MS defaults to 300000.'
	@printf '%s\n' '  One active request, no queue. Disconnects retain the slot until completion or timeout.'
	@printf '%s\n' '  POST /synthesize {"text":"Hello","voice":"af_heart","speed":1} returns mono 24 kHz PCM16 WAV.'
	@printf '%s\n' '  GET /voices lists supported voices; GET /healthz reports readiness and busy state.'
	@printf '%s\n' '  Limits: 32 KiB JSON, 4000 UTF-16 units / 16000 UTF-8 bytes, speed 0.5..2, 32 MiB WAV.'
	@printf '%s\n' '  The generated filesystem queue is unused; Node owns the worker and its lifecycle.'

install:
	npm install
	$(MAKE) install.python

build:
	npm run build --if-present

start:
	./scripts/run-with-env-dir ./env-dir ./run

bounce:
	@sh ../../infrastructure/local-stack/bounce kokoro

.PHONY: install.js install.python consumer

install.js:
	npm install

install.python:
	sh ./scripts/install-python "$(PYTHON)" "$(TORCH_BACKEND)"

install.model:
	./scripts/run-with-env-dir ./env-dir cli/.venv/bin/python3 cli/consumer.py --download

consumer:
	./scripts/run-with-env-dir ./env-dir ./run-consumer
