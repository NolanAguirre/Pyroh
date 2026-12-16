SELECT 'CREATE DATABASE credentials'
WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname = 'credentials')
\gexec
