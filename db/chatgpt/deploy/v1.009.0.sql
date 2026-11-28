BEGIN;

CREATE TABLE IF NOT EXISTS chatgpt.workspace_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL REFERENCES chatgpt.accounts (id),
    workspace_id UUID NOT NULL,
    default_reasoning_effort public.citext REFERENCES chatgpt.reasoning_efforts (name),
    default_model public.citext,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (account_id, workspace_id),
    FOREIGN KEY (workspace_id, account_id) REFERENCES chatgpt.workspaces (id, account_id)
);

COMMIT;
