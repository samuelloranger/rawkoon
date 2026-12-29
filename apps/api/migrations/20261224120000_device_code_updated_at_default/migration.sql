-- better-auth does not know this column, so inserts rely on the default.
ALTER TABLE "ba_device_codes" ALTER COLUMN "updated_at" SET DEFAULT CURRENT_TIMESTAMP;
