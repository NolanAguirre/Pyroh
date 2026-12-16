.DEFAULT_GOAL := help
.PHONY: help

help:
	@echo 'help  Show credential key rotation and backup procedures'
	@echo 'Keys belong to the service OS user. Use a private directory (0700) and raw 32-byte files (0600).'
	@echo 'Default private/active is generated once on first start with an empty version table.'
	@echo 'For managed storage set CREDENTIALS_KEY_DIR with an existing active file. Never put key bytes in env-dir.'
	@echo 'Rotate under a maintenance window with writes paused. Preserve active as <lowercase SHA-256 hex>.key.'
	@echo 'Atomically replace active with 32 new cryptographically random bytes and bounce credentials.'
	@echo 'Use the scoped rewrap operation per credential, including revoked ones. This preserves provider revisions.'
	@echo 'Keep old keys until no versions or retained backups need them. Never reuse them for new writes.'
	@echo 'Back up a consistent encrypted dump of the credentials database including Sqitch and grants.'
	@echo 'Escrow the matching complete key directory separately with restricted access. Keep login recovery separate.'
	@echo 'Restore offline into an isolated database with the store role, restore matching keys and permissions,'
	@echo 'reconcile grants and revocations since backup, then bounce before allowing access.'
