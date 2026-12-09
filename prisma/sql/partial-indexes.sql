CREATE UNIQUE INDEX IF NOT EXISTS ux_migration_one_active_per_workspace
ON "MigrationJob" ("workspaceId")
WHERE status IN ('QUEUED', 'RUNNING', 'PAUSED_QUOTA', 'PAUSED_AUTH');
