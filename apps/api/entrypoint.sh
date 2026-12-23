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

MAX_RETRIES=60
RETRY_COUNT=0

check_db() {
  OUTPUT=$(bunx prisma7 db execute --stdin 2>&1 <<EOF
SELECT 1;
EOF
)
  return $?
}

until check_db; do
  RETRY_COUNT=$((RETRY_COUNT + 1))
  if [ "$RETRY_COUNT" -ge "$MAX_RETRIES" ]; then
    echo "ERROR: Database not ready after ${MAX_RETRIES} attempts. Last error:"
    echo "$OUTPUT"
    exit 1
  fi
  if [ "$RETRY_COUNT" -le 3 ]; then
    echo "Database not ready (attempt ${RETRY_COUNT}/${MAX_RETRIES}). Error: $OUTPUT"
  else
    echo "Database not ready, retrying in 2s... (attempt ${RETRY_COUNT}/${MAX_RETRIES})"
  fi
  sleep 2
done
echo "Database is ready."

# Use the client generated in the image's prod-deps stage. Regenerating it
# here would require the runtime UID to own the image's node_modules.

run_migrate_deploy() {
  # Capture output so we can decide what to do on failure
  set +e
  OUT="$(bunx prisma7 migrate deploy 2>&1)"
  CODE=$?
  set -e

  echo "$OUT"
  return "$CODE"
}

# Dump first when migrations are pending; a failed dump must stop the migration.
if ! bun --no-env-file src/scripts/preMigrateBackup.ts; then
  echo "ERROR: not migrating, because the pre-migration database backup failed (see above)."
  echo "Fix the cause, or set DB_BACKUP_BEFORE_MIGRATE=false to migrate without a backup."
  exit 1
fi

echo "Running database migrations..."
if run_migrate_deploy; then
  echo "Migrations complete."
else
  echo "Migrate deploy failed. Checking if this looks like an existing-schema baseline case..."

  # Heuristics: Prisma/DB errors commonly seen when tables/constraints already exist
  if echo "$OUT" | grep -qiE \
    "already exists|relation .* exists|Duplicate (key|column)|schema is not empty|P3005|P3018|P3019"; then
    echo "Looks like existing schema. Baseline '0_init' then retrying migrate deploy..."

    # This marks the migration as applied so Prisma doesn't try to recreate stuff.
    # If 0_init doesn't exist locally, this SHOULD fail (and we want it to fail).
    bunx prisma7 migrate resolve --applied 0_init

    run_migrate_deploy
    echo "Migrations complete after baseline."
  else
    echo "ERROR: migrate deploy failed for a reason unrelated to baseline. Exiting."
    exit 1
  fi
fi

echo "Starting API server..."
# --no-env-file: configuration comes from the container environment
# (compose env_file / -e), never from a .env inside a mounted volume.
exec bun --no-env-file src/index.ts