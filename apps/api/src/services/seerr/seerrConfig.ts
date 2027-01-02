import { getIntegrationConfigRecord } from "@rawkoon/api/services/integrationConfigCache";
import { normalizeSeerrConfig } from "@rawkoon/api/utils/integrations/normalizers";
import type { SeerrIntegrationConfig } from "@rawkoon/api/utils/integrations/types";

/** The enabled Seerr connection, with its stored key decrypted, or null when unconfigured. */
export async function getSeerrConfig(): Promise<SeerrIntegrationConfig | null> {
  const row = await getIntegrationConfigRecord("seerr");
  if (!row?.enabled) return null;
  return normalizeSeerrConfig(row.config);
}
