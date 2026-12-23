import { db } from "@rawkoon/api/db/client";
import type { Json } from "@rawkoon/api/db/types";

const TTL_MS = 60_000;

type IntegrationConfigRow = {
  enabled: boolean;
  config: Json | null;
};

const cache = new Map<
  string,
  { at: number; row: IntegrationConfigRow | null }
>();

/** Drop cached integration row(s). Call after admin updates integration settings if immediate consistency is required. */
export function invalidateIntegrationConfigCache(
  integrationType?: string,
): void {
  if (integrationType) {
    cache.delete(integrationType);
  } else {
    cache.clear();
  }
}

/**
 * Short-lived in-memory cache (60s TTL) for `prisma.integration.findFirst({ where: { type } })`
 * with `{ enabled, config }`. Reduces duplicate DB hits across services and dashboard utils.
 */
export async function getIntegrationConfigRecord(
  integrationType: string,
): Promise<IntegrationConfigRow | null> {
  const now = Date.now();
  const hit = cache.get(integrationType);
  if (hit && now - hit.at < TTL_MS) {
    return hit.row;
  }

  const integration = await db.orm.public.Integration.where({
    type: integrationType,
  })
    .select("enabled", "config")
    .first();

  const row: IntegrationConfigRow | null = integration
    ? { enabled: integration.enabled, config: integration.config ?? null }
    : null;

  cache.set(integrationType, { at: now, row });
  return row;
}
