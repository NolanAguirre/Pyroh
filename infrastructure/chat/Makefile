.DEFAULT_GOAL := help
.PHONY: help reload

help:
	@echo 'reload  Reload nginx with Chat UI and API routing'
	@echo 'UI      /chat/ -> localhost:6015'
	@echo 'API     /chat/api/ -> localhost:6014'

reload:
	$(MAKE) -C ../../services/nginx reload
