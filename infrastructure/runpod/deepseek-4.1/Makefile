.DEFAULT_GOAL := help
.PHONY: help volume cache deploy recover

help:
	@printf '%s\n' \
	  'Use Python 3.10+ on Unix. Export RUNPOD_API_KEY locally with pod and catalog access and volume read access.' \
	  'Use RUNPOD_VOLUME_ID for an existing network volume in a center with B200 and CPU capacity.' \
	  'Or run make volume RUNPOD_DATA_CENTER=... with Terraform 1.6+ and volume write access.' \
	  'This creates paid persistent storage (RUNPOD_VOLUME_GB defaults to 600). Keep the Terraform state.' \
	  'Without RUNPOD_VOLUME_ID, cache and deploy read the Terraform volume_id output.' \
	  'make cache downloads the model to /workspace on a separate CPU pod (2 hours max, up to USD 1/hour).' \
	  'make deploy runs 4 B200 GPUs for an enabled, fresh Harness queue with pending work.' \
	  'Set HARNESS_SUMMARY_PROVIDER=runpod in Harness, enable briefing, and use the same queue and model here.' \
	  'DEEPSEEK_QUEUE_DIR must be absolute (default ~/.harness/deepseek).' \
	  'DEEPSEEK_MODEL defaults to deepseek-ai/DeepSeek-V4.1-Flash-1214. DEEPSEEK_CONCURRENCY is 32 to 64 (default 32).' \
	  'GPU time includes startup and ends after 8 quiet seconds or at 20 minutes. Compute target USD 16.' \
	  'Saved replies get up to 60 seconds to trigger more work. Later parts remain queued for the next run.' \
	  'Live rates above USD 48/hour total are refused. Billing delays, storage and transfers can cost extra.' \
	  'Keep the controller running. Ctrl-C terminates the pod. Unfinished jobs stay queued.' \
	  'After interruption use make recover with the same queue and account to remove the recorded pod.' \
	  'If cleanup fails, terminate that exact pod in the RunPod console. stopAt stops compute only.' \
	  'The network volume keeps billing until removed separately. Terraform prevents accidental deletion.'

volume: export TF_VAR_data_center = $(RUNPOD_DATA_CENTER)
volume: export TF_VAR_volume_gb = $(or $(RUNPOD_VOLUME_GB),600)
volume:
	@test -n "$$RUNPOD_API_KEY" && test -n "$$TF_VAR_data_center" && test -z "$$RUNPOD_VOLUME_ID" || \
	  { echo 'Set RUNPOD_API_KEY and RUNPOD_DATA_CENTER, and unset RUNPOD_VOLUME_ID to create storage.' >&2; exit 1; }
	terraform init
	terraform apply

cache deploy recover:
	@python3 -u scripts/controller $@
