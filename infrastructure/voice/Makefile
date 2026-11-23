.DEFAULT_GOAL := help
.PHONY: help reload

help:
	@echo 'reload  Reload nginx with voice API routing'
	@echo 'API     /api/voice/transcriptions (also under /harness)'

reload:
	$(MAKE) -C ../../services/nginx reload
