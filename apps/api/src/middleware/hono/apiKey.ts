import { db } from "@rawkoon/api/db/kysely";
import { createMiddleware } from "hono/factory";
import { forbidden, unauthorized } from "@rawkoon/api/errors";
import { apiKeyApi } from "@rawkoon/api/lib/apiKeyApi";

/**
 * Hono port of `requireApiKey`. Guards a route with a better-auth API key in the
 * `x-api-key` header (used by service consumers such as Labby). The key must
 * belong to an administrator.
 */
export const requireApiKey = createMiddleware(async (c, next) => {
  const key = c.req.header("x-api-key");
  if (!key) return unauthorized("Missing API key (send x-api-key)");

  const { valid, key: record } = await apiKeyApi.verifyApiKey({
    body: { key },
  });
  if (!valid || !record) return unauthorized("Invalid or expired API key");

  const owner = await db
    .selectFrom("users")
    .select("is_admin")
    .where("id", "=", record.referenceId)
    .executeTakeFirst();
  if (!owner?.is_admin)
    return forbidden("This API key's owner must be an administrator");

  await next();
});
