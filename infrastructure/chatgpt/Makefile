.DEFAULT_GOAL := help
.PHONY: help reload

help:
	@echo 'reload  Reload nginx with chatgpt UI and API routing'
	@echo 'UI      /chatgpt/ -> localhost:6015'
	@echo 'API     /chatgpt/api/ -> localhost:6014'

reload:
	$(MAKE) -C ../../services/nginx reload
