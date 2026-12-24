import { createMiddleware } from "hono/factory";
import { db } from "@rawkoon/api/db/client";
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

  const owner = await db.orm.public.User.whereUnique({
    id: record.referenceId,
  })
    .select("isAdmin")
    .first();
  if (!owner?.isAdmin)
    return forbidden("This API key's owner must be an administrator");

  await next();
});
