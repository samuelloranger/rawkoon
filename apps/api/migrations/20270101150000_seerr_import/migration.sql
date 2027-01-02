-- Links an imported Seerr (Overseerr/Jellyseerr) account to its Rawkoon user
-- so re-runs update instead of duplicating.
ALTER TABLE "users" ADD COLUMN "seerr_user_id" INTEGER;
CREATE UNIQUE INDEX "uq_users_seerr_user_id" ON "users"("seerr_user_id")
  WHERE "seerr_user_id" IS NOT NULL;
