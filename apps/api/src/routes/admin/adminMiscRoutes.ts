import { strictInt } from "@rawkoon/api/utils/strictInt";
import { Hono } from "hono";
import { UAParser } from "ua-parser-js";
import { resolveUserFullName } from "@rawkoon/shared/utils";
import { badRequest, ok, serverError } from "@rawkoon/api/errors";
import type { Env } from "@rawkoon/api/honoEnv";
import {
  deleteWebPushSubscription,
  listActiveSessions,
  listWebPushSubscriptions,
  revokeSession,
  revokeUserSessions,
} from "@rawkoon/api/services/admin/adminSessions";

// Mounted under /api/admin; requireAdmin is applied at the admin parent.
export const adminMiscRoutes = new Hono<Env>()
  .get("/sessions", async () => {
    try {
      const sessions = await listActiveSessions();

      return ok({
        success: true,
        sessions: sessions.map((session) => {
          const ua = session.userAgent
            ? new UAParser(session.userAgent).getResult()
            : null;
          return {
            id: session.id,
            user_id: session.userId,
            user_email: session.user.email,
            user_name: resolveUserFullName(session.user),
            expires_at: session.expiresAt.toISOString(),
            created_at: session.createdAt.toISOString(),
            ip_address: session.ipAddress ?? null,
            provider_id: session.providerId ?? null,
            device: ua
              ? { browser: ua.browser.name ?? null, os: ua.os.name ?? null }
              : null,
          };
        }),
      });
    } catch (error) {
      console.error("Error listing sessions:", error);
      return serverError("Failed to list sessions");
    }
  })

  .delete("/sessions/:id", async (c) => {
    try {
      await revokeSession(c.req.param("id"));
      return ok({ success: true, message: "Session revoked" });
    } catch (error) {
      console.error("Error revoking session:", error);
      return serverError("Failed to revoke session");
    }
  })

  .delete("/sessions/user/:userId", async (c) => {
    try {
      await revokeUserSessions(c.req.param("userId"));
      return ok({ success: true, message: "All sessions revoked" });
    } catch (error) {
      console.error("Error revoking user sessions:", error);
      return serverError("Failed to revoke sessions");
    }
  })

  .get("/web-push", async () => {
    try {
      const subs = await listWebPushSubscriptions();

      return ok({
        success: true,
        subscriptions: subs.map((s) => ({
          id: s.id,
          user_id: s.userId,
          user_email: s.user.email,
          user_name: resolveUserFullName(s.user),
          endpoint: s.endpoint ? s.endpoint.slice(0, 40) + "..." : null,
          device_name: s.deviceName,
          os_name: s.osName,
          os_version: s.osVersion,
          browser_name: s.browserName,
          browser_version: s.browserVersion,
          platform: s.platform,
          created_at: s.createdAt?.toISOString() ?? null,
          updated_at: s.updatedAt?.toISOString() ?? null,
        })),
      });
    } catch (error) {
      console.error("Error listing web push subscriptions:", error);
      return serverError("Failed to list web push subscriptions");
    }
  })

  .delete("/web-push/:id", async (c) => {
    const id = strictInt(c.req.param("id"));
    if (isNaN(id)) return badRequest("Invalid subscription ID");

    try {
      await deleteWebPushSubscription(id);
      return ok({ success: true, message: "Web push subscription deleted" });
    } catch (error) {
      console.error("Error deleting web push subscription:", error);
      return serverError("Failed to delete web push subscription");
    }
  });
