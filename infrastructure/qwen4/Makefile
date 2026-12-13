.DEFAULT_GOAL := help
.PHONY: help install start consumer package deploy

help:
	@printf '%s\n' \
	  'qwen4 is not registered in the local scan; nothing starts automatically.' \
	  'install/start/consumer/package/deploy forward to services/qwen4.' \
	  'Remote deployments: qwen4:PORT (6021) and qwen4-consumer:-.' \
	  'Provision a shared persistent QUEUE_DIR writable by both service accounts.' \
	  'Use a shared Unix group, directory mode 2770, and the same GPU_LOCK_PATH as other workers.' \
	  'Install Python dependencies and model files explicitly on the remote CUDA host.' \
	  'Set HOST=0.0.0.0 on the remote API only if network access is needed.' \
	  'See make -C ../../services/qwen4 help for environment and installation options.'

install start consumer package deploy:
	$(MAKE) -C ../../services/qwen4 $@
