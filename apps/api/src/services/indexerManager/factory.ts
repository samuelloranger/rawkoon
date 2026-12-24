import { db } from "../../db/kysely";
import { getIntegrationConfigRecord } from "../integrationConfigCache";
import {
  normalizeProwlarrConfig,
  normalizeJackettConfig,
} from "../../utils/integrations/normalizers";
import { ProwlarrAdapter } from "./prowlarrAdapter";
import { JackettAdapter } from "./jackettAdapter";
import type { IndexerManagerAdapter } from "./types";

/**
 * Return the currently active IndexerManagerAdapter based on
 * MediaSettings.activeIndexerManager.
 *
 * Returns null if no indexer is configured or the selected integration is disabled.
 */
export async function getActiveIndexerManager(): Promise<IndexerManagerAdapter | null> {
  const row = await db
    .insertInto("media_settings")
    .values({ id: 1, updated_at: new Date() })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        updated_at: (eb) => eb.ref("media_settings.updated_at"),
      }),
    )
    .returning("active_indexer_manager")
    .executeTakeFirstOrThrow();

  const active = row.active_indexer_manager;
  if (!active) return null;

  if (active === "prowlarr") {
    const integration = await getIntegrationConfigRecord("prowlarr");
    if (!integration?.enabled) return null;
    const config = normalizeProwlarrConfig(integration.config);
    if (!config) return null;
    return new ProwlarrAdapter(config);
  }

  if (active === "jackett") {
    const integration = await getIntegrationConfigRecord("jackett");
    if (!integration?.enabled) return null;
    const config = normalizeJackettConfig(integration.config);
    if (!config) return null;
    return new JackettAdapter(config);
  }

  return null;
}
