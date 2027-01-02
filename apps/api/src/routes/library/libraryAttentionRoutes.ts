import { Hono } from "hono";
import { z } from "zod";
import { strictInt } from "@rawkoon/api/utils/strictInt";

import {
  badRequest,
  forbidden,
  ok,
  serverError,
  unauthorized,
} from "@rawkoon/api/errors";
import type { Env } from "@rawkoon/api/honoEnv";
import { resolveUser } from "@rawkoon/api/middleware/auth";
import { validationFailure } from "@rawkoon/api/middleware/validate";
import {
  listOpenLibraryAttentionForApi,
  dismissLibraryAttentionAlert,
} from "@rawkoon/api/services/libraryAttention/libraryAttentionApi";

const dismissBody = z.object({
  remove_download: z.boolean().optional(),
  /** Only read together with `remove_download`. */
  delete_files: z.boolean().optional(),
});

/**
 * GET /api/library/attention
 * PATCH /api/library/attention/:alertId/dismiss
 *
 * Self-guards via an inline resolveUser + admin check (401/403); effectively
 * admin-only, so no separate route-level guard is added.
 */
export const libraryAttentionRoutes = new Hono<Env>()
  .get("/attention", async (c) => {
    const u = await resolveUser(c.req.raw);
    if (!u) return unauthorized();
    if (!u.is_admin) return forbidden();
    try {
      return ok(await listOpenLibraryAttentionForApi());
    } catch (error) {
      console.error("[library/attention]", error);
      return serverError("Failed to fetch library attention");
    }
  })

  .patch("/attention/:alertId/dismiss", async (c) => {
    const u = await resolveUser(c.req.raw);
    if (!u) return unauthorized();
    if (!u.is_admin) return forbidden();
    try {
      const alertId = strictInt(c.req.param("alertId"));
      if (!Number.isFinite(alertId)) return badRequest("Invalid alert id");
      // Older clients send no body, which only dismisses.
      const hasBody = (await c.req.text()) !== "";
      const body = dismissBody.safeParse(
        hasBody ? await c.req.json().catch(() => null) : {},
      );
      if (!body.success) return validationFailure(body.error.issues);
      const dismissed = await dismissLibraryAttentionAlert(
        alertId,
        body.data.remove_download
          ? { deleteFiles: body.data.delete_files ?? false }
          : undefined,
      );
      if (!dismissed) return badRequest("Alert not found or not open");
      return ok({ success: true });
    } catch (error) {
      console.error("[library/attention/dismiss]", error);
      return serverError("Failed to dismiss alert");
    }
  });
