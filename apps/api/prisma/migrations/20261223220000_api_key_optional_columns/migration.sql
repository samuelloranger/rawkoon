-- better-auth declares these fields optional and can write NULL to them; its Prisma 8 adapter refuses required columns.
ALTER TABLE "ba_api_keys"
  ALTER COLUMN "enabled" DROP NOT NULL,
  ALTER COLUMN "rate_limit_enabled" DROP NOT NULL,
  ALTER COLUMN "request_count" DROP NOT NULL;
