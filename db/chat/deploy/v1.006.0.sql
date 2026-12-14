BEGIN;

CREATE TABLE IF NOT EXISTS chatgpt.account_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL UNIQUE REFERENCES chatgpt.accounts (id),
    default_workspace_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE,
    FOREIGN KEY (default_workspace_id, account_id) REFERENCES chatgpt.workspaces (id, account_id)
);

COMMIT;
