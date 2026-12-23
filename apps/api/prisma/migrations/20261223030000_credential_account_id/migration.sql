-- better-auth only accepts a credential account whose account_id is the user id; older rows hold the email.
UPDATE "ba_accounts"
SET "account_id" = "user_id"
WHERE "provider_id" = 'credential' AND "account_id" <> "user_id";
