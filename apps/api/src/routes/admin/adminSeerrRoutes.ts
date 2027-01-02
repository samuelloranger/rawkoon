import { Hono } from "hono";
import { badGateway, ok, serviceUnavailable } from "@rawkoon/api/errors";
import { describeError } from "@rawkoon/api/utils/describeError";
import type { Env } from "@rawkoon/api/honoEnv";
import { getSeerrConfig } from "@rawkoon/api/services/seerr/seerrConfig";
import {
  applySeerrImport,
  previewSeerrImport,
} from "@rawkoon/api/services/seerr/seerrImport";

// Mounted under /api/admin; requireAdmin is applied at the admin parent.
export const adminSeerrRoutes = new Hono<Env>()
  .post("/seerr/preview", async () => {
    const config = await getSeerrConfig();
    if (!config)
      return serviceUnavailable("Seerr integration is not configured");
    try {
      return ok({ preview: await previewSeerrImport(config) });
    } catch (error) {
      console.error("[seerr] preview failed:", error);
      return badGateway(`Failed to connect to Seerr: ${describeError(error)}`);
    }
  })
  .post("/seerr/import", async () => {
    const config = await getSeerrConfig();
    if (!config)
      return serviceUnavailable("Seerr integration is not configured");
    try {
      return ok({ result: await applySeerrImport(config) });
    } catch (error) {
      console.error("[seerr] import failed:", error);
      return badGateway(`Failed to connect to Seerr: ${describeError(error)}`);
    }
  });
