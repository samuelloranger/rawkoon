#!/bin/sh
set -eu

echo "Waiting for database to be ready..."

# Check if DATABASE_URL is set
if [ -z "$DATABASE_URL" ]; then
  echo "ERROR: DATABASE_URL environment variable is not set"
  exit 1
fi

# Strip the password (user:***@host) rather than cutting at the last @,
# which left postgresql://user:password*** in every container log.
echo "Using DATABASE_URL: $(printf '%s' "$DATABASE_URL" | sed -E 's#://([^:/@]+):[^@]*@#://\1:***@#')"

if ! bun --no-env-file src/db/migrate.ts wait; then
  echo "ERROR: the database did not become ready (see above)."
  exit 1
fi
echo "Database is ready."

# A restore scheduled from Settings runs before backups and migrations.
if ! bun --no-env-file src/scripts/restoreBackup.ts; then
  echo "ERROR: not starting, because the scheduled database restore failed (see above)."
  exit 1
fi

# Dump first when migrations are pending; a failed dump must stop the migration.
if ! bun --no-env-file src/scripts/preMigrateBackup.ts; then
  echo "ERROR: not migrating, because the pre-migration database backup failed (see above)."
  echo "Fix the cause, or set DB_BACKUP_BEFORE_MIGRATE=false to migrate without a backup."
  exit 1
fi

echo "Running database migrations..."
if ! bun --no-env-file src/db/migrate.ts; then
  echo "ERROR: not starting, because a migration failed (see above). Nothing of it was applied."
  exit 1
fi

echo "Starting API server..."
# --no-env-file: configuration comes from the container environment
# (compose env_file / -e), never from a .env inside a mounted volume.
exec bun --no-env-file src/index.ts