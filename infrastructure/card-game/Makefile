.DEFAULT_GOAL := help
.PHONY: help install db.init db.deploy up down restart reload

help:
	@printf '%s\n' 'install    Install both Node services and React UIs' 'db.init    Create the creator and player PostgreSQL 14 databases' 'db.deploy  Deploy both databases with Sqitch' 'up         Start both APIs and UIs under the running local-stack supervisor' 'down       Stop both APIs and UIs' 'restart    Restart both APIs and UIs' 'reload     Reload the shared Nginx routing'
	@printf '%s\n' 'Setup: make install db.init db.deploy, then start the local stack and run make up reload here.' 'The new scan entries stay stopped until make up is requested.' 'Creator: http://localhost:6060/card-game-creator/ (API 6021, UI 6022)' 'Player:  http://localhost:6060/card-game-player/ (API 6023, UI 6024)'

install:
	$(MAKE) -C ../../services/card-game-creator install
	$(MAKE) -C ../../services/card-game-player install
	$(MAKE) -C ../../ui/card-game-creator install
	$(MAKE) -C ../../ui/card-game-player install

db.init:
	$(MAKE) -C ../../db/card-game-creator init
	$(MAKE) -C ../../db/card-game-player init

db.deploy:
	$(MAKE) -C ../../db/card-game-creator deploy
	$(MAKE) -C ../../db/card-game-player deploy

up down restart:
	$(MAKE) -C ../local-stack $@ SERVICE=services.card-game-creator.start
	$(MAKE) -C ../local-stack $@ SERVICE=services.card-game-player.start
	$(MAKE) -C ../local-stack $@ SERVICE=ui.card-game-creator.start
	$(MAKE) -C ../local-stack $@ SERVICE=ui.card-game-player.start

reload:
	$(MAKE) -C ../../services/nginx reload
