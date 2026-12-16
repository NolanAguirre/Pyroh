.PHONY: help host start cache docker docker-cache

help:
	@printf '%s\n' \
		'RunPod controller (from services/deepseek)' \
		'  make -C ../../infrastructure/runpod/deepseek-4.1 deploy' \
		'' \
		'Worker in vllm/vllm-openai:v0.35.0 (CUDA 13.2.1)' \
		'  make cache         Download the model on CPU or GPU to HF_HOME (/workspace/huggingface)' \
		'  make start         Run sh scripts/start from /opt/deepseek on the GPU host' \
		'  Plan for 4 B200 GPUs, 224 GiB free RAM and at least 511 GB for weights plus cache overhead.' \
		'' \
		'Self-hosted Docker with an NVIDIA driver and NVIDIA Container Toolkit' \
		'  make host          Optional root setup on a dedicated Debian or Ubuntu GPU machine' \
		'                     Requires a CUDA 13.2 compatible driver. Installs the container runtime,' \
		'                     restarts Docker and pulls vLLM with CUDA. Skip this on RunPod.' \
		'  make docker-cache  Download on CPU to host HF_HOME (~/.cache/huggingface)' \
		'  make docker        Use all visible GPUs and publish on 127.0.0.1:8080' \
		'  Use a streaming HTTPS reverse proxy without response buffering for remote clients.' \
		'' \
		'Worker environment' \
		'  Export DEEPSEEK_TOKEN for Bearer auth on GET /healthz and POST /v1/summary.' \
		'  DEEPSEEK_MODEL=deepseek-ai/DeepSeek-V4.1-Flash-1214   HF_TOKEN optional' \
		'  DEEPSEEK_CONCURRENCY=32 (32 to 64)  DEEPSEEK_TP=4  DEEPSEEK_VRAM_FRACTION=0.90' \
		'  DEEPSEEK_CONTEXT=131072             DEEPSEEK_OUTPUT_TOKENS=8192' \
		'' \
		'Harness environment' \
		'  HARNESS_SUMMARY_PROVIDER=agent (default), runpod or self-hosted' \
		'  DEEPSEEK_QUEUE_DIR defaults to ~/.harness/deepseek and must be absolute.' \
		'  For self-hosted, set DEEPSEEK_URL and matching DEEPSEEK_TOKEN.' \
		'  Keep DEEPSEEK_MODEL and DEEPSEEK_CONCURRENCY in sync with the worker.'

host:
	sh scripts/host

start:
	sh scripts/start

cache:
	sh scripts/cache

docker:
	sh scripts/docker start

docker-cache:
	sh scripts/docker cache
