import { Hono } from "hono";
import { z } from "zod";
import {
  findIntegrationRow,
  upsertIntegrationRow,
} from "@rawkoon/api/services/integrations/integrationSettings";
import {
  isValidHttpUrl,
  normalizeUrl,
} from "@rawkoon/api/utils/integrations/utils";
import { normalizeSeerrConfig } from "@rawkoon/api/utils/integrations/normalizers";
import { logActivity } from "@rawkoon/api/utils/activityLogs";
import { encrypt } from "@rawkoon/api/services/crypto";
import { invalidateIntegrationConfigCache } from "@rawkoon/api/services/integrationConfigCache";
import { badRequest, ok, serverError } from "@rawkoon/api/errors";
import type { Env } from "@rawkoon/api/honoEnv";
import { jsonV } from "@rawkoon/api/middleware/validate";
import {
  failedTest,
  resolveTestTarget,
  testBodySchema,
} from "@rawkoon/api/utils/integrations/testConnection";
import { probeSeerr } from "@rawkoon/api/services/seerr/seerrClient";

// Mounted under /api/integrations; requireAdmin is applied at the parent.
export const seerrIntegrationRoutes = new Hono<Env>()
  .get("/seerr", async () => {
    try {
      const integration = await findIntegrationRow("seerr");
      const config = normalizeSeerrConfig(integration?.config);
      return ok({
        integration: {
          type: "seerr",
          enabled: integration?.enabled || false,
          website_url: config?.website_url || "",
          api_key: "",
          api_key_set: Boolean(config?.api_key),
        },
      });
    } catch (error) {
      console.error("Error fetching Seerr integration config:", error);
      return serverError("Failed to fetch Seerr integration config");
    }
  })
  .put(
    "/seerr",
    jsonV(
      z.object({
        website_url: z.string(),
        api_key: z.string().optional(),
        enabled: z.boolean().optional(),
      }),
    ),
    async (c) => {
      const body = c.req.valid("json");
      const websiteUrl = normalizeUrl(body.website_url);
      const existing = normalizeSeerrConfig(
        (await findIntegrationRow("seerr"))?.config,
      );
      const apiKey = body.api_key?.trim() || existing?.api_key || "";
      const enabled = body.enabled ?? true;

      if (!websiteUrl || !isValidHttpUrl(websiteUrl)) {
        return badRequest("Invalid website_url. Must be a valid http(s) URL.");
      }
      if (!apiKey) return badRequest("api_key is required");

      try {
        const integration = await upsertIntegrationRow({
          type: "seerr",
          enabled,
          config: { website_url: websiteUrl, api_key: encrypt(apiKey) },
        });
        await invalidateIntegrationConfigCache("seerr");
        await logActivity({
          type: "integration_updated",
          userId: c.get("user").id,
          payload: { integration_type: "seerr" },
        });
        return ok({
          success: true,
          integration: {
            type: "seerr",
            enabled: integration.enabled,
            website_url: websiteUrl,
            api_key: "",
            api_key_set: true,
          },
        });
      } catch (error) {
        console.error("Error saving Seerr integration config:", error);
        return serverError("Failed to save Seerr integration config");
      }
    },
  )
  .post("/seerr/test", jsonV(testBodySchema), async (c) => {
    const stored = normalizeSeerrConfig(
      (await findIntegrationRow("seerr"))?.config,
    );
    const target = resolveTestTarget(c.req.valid("json"), stored);
    if ("error" in target) return badRequest(target.error);
    try {
      await probeSeerr(target);
      return ok({ success: true });
    } catch (error) {
      return ok(failedTest(error, "Seerr"));
    }
  });
