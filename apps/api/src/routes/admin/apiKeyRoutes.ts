import { isRecordNotFound, isUniqueViolation } from "@rawkoon/api/db/errors";
import { Hono } from "hono";
import { z } from "zod";
import { MCP_SCOPES } from "@rawkoon/shared/types";
import { badRequest, notFound, ok, serverError } from "@rawkoon/api/errors";
import type { Env } from "@rawkoon/api/honoEnv";
import { jsonV } from "@rawkoon/api/middleware/validate";
import { parseMcpScopes } from "@rawkoon/api/services/mcp/mcpScopes";
import {
  createApiKey,
  deleteApiKey,
  listApiKeys,
  updateApiKeyScopes,
} from "@rawkoon/api/services/admin/adminApiKeys";

const MAX_EXPIRY_DAYS = 365;

const mcpScopesSchema = z.array(z.enum(MCP_SCOPES));

type ApiKeyRow = {
  id: string;
  name: string | null;
  start: string | null;
  prefix: string | null;
  enabled: boolean;
  permissions: string | null;
  lastRequest: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
};

function mapApiKey(row: ApiKeyRow) {
  return {
    id: row.id,
    name: row.name,
    start: row.start,
    prefix: row.prefix,
    enabled: row.enabled,
    mcp_scopes: parseMcpScopes(row.permissions),
    last_used_at: row.lastRequest?.toISOString() ?? null,
    expires_at: row.expiresAt?.toISOString() ?? null,
    created_at: row.createdAt.toISOString(),
  };
}

// Mounted under /api/admin; requireAdmin is applied at the admin parent.
export const adminApiKeyRoutes = new Hono<Env>()
  .get("/api-keys", async () => {
    try {
      const rows = await listApiKeys();
      return ok({ api_keys: rows.map(mapApiKey) });
    } catch (error) {
      console.error("Error listing API keys:", error);
      return serverError("Failed to list API keys");
    }
  })
  .post(
    "/api-keys",
    jsonV(
      z.object({
        name: z.string(),
        expires_in_days: z.number().optional(),
        mcp_scopes: mcpScopesSchema.optional(),
      }),
    ),
    async (c) => {
      const body = c.req.valid("json");
      const name = body.name.trim();
      if (!name) return badRequest("Name is required");

      const days = body.expires_in_days;
      if (
        days !== undefined &&
        (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS)
      ) {
        return badRequest(
          `Expiration must be a whole number of days between 1 and ${MAX_EXPIRY_DAYS}`,
        );
      }

      try {
        const result = await createApiKey(
          name,
          days,
          c.req.raw.headers,
          body.mcp_scopes ?? [],
        );
        if (result.status === "duplicate") {
          return badRequest("An API key with this name already exists");
        }
        if (result.status === "failed") {
          return serverError("Failed to create API key");
        }

        // `key` (the plaintext) is returned exactly once and never stored.
        return ok({ key: result.key, api_key: mapApiKey(result.row) }, 201);
      } catch (error) {
        if (isUniqueViolation(error)) {
          return badRequest("An API key with this name already exists");
        }
        console.error("Error creating API key:", error);
        return serverError("Failed to create API key");
      }
    },
  )
  .patch(
    "/api-keys/:id",
    jsonV(z.object({ mcp_scopes: mcpScopesSchema })),
    async (c) => {
      const body = c.req.valid("json");
      try {
        const result = await updateApiKeyScopes(
          c.req.param("id"),
          body.mcp_scopes,
        );
        if (result.status === "not_found") return notFound("API key not found");
        return ok({ api_key: mapApiKey(result.row) });
      } catch (error) {
        console.error("Error updating API key scopes:", error);
        return serverError("Failed to update API key scopes");
      }
    },
  )
  .delete("/api-keys/:id", async (c) => {
    try {
      await deleteApiKey(c.req.param("id"));
      return ok({ success: true });
    } catch (error) {
      if (isRecordNotFound(error)) return notFound("API key not found");
      console.error("Error deleting API key:", error);
      return serverError("Failed to delete API key");
    }
  });
