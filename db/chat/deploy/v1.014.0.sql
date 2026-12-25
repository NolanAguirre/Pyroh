BEGIN;

INSERT INTO chatgpt.reasoning_efforts (name)
VALUES ('none'), ('max')
ON CONFLICT (name) DO NOTHING;

COMMIT;
