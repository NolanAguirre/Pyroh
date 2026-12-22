BEGIN;

CREATE SCHEMA IF NOT EXISTS chatgpt_private;
REVOKE ALL ON SCHEMA chatgpt_private FROM PUBLIC;

CREATE TABLE IF NOT EXISTS chatgpt_private.workspace_mcp_providers (
    name public.citext PRIMARY KEY
);

INSERT INTO chatgpt_private.workspace_mcp_providers (name)
VALUES ('vpr')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS chatgpt_private.workspace_mcp_links (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL REFERENCES chatgpt.accounts (id),
    workspace_id UUID NOT NULL,
    provider public.citext NOT NULL REFERENCES chatgpt_private.workspace_mcp_providers (name),
    link_id UUID NOT NULL,
    token BYTEA NOT NULL CHECK (OCTET_LENGTH(token) = 32),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE,
    FOREIGN KEY (workspace_id, account_id) REFERENCES chatgpt.workspaces (id, account_id),
    UNIQUE (account_id, workspace_id, provider)
);

REVOKE ALL ON ALL TABLES IN SCHEMA chatgpt_private FROM PUBLIC;

COMMIT;
