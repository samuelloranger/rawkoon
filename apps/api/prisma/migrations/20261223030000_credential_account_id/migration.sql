-- better-auth only accepts a credential account whose account_id is the user id; older rows hold the email.

-- A better-auth password reset added a second, correct row; drop the stale one so its old password cannot match.
DELETE FROM "ba_accounts" AS stale
USING "ba_accounts" AS valid
WHERE stale."provider_id" = 'credential'
  AND stale."account_id" <> stale."user_id"
  AND valid."provider_id" = 'credential'
  AND valid."user_id" = stale."user_id"
  AND valid."account_id" = valid."user_id";

UPDATE "ba_accounts"
SET "account_id" = "user_id"
WHERE "provider_id" = 'credential' AND "account_id" <> "user_id";
