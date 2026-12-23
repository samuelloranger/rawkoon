import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";

type IndexerManagerType = "jackett" | "prowlarr";

/**
 * Keep media_settings.activeIndexerManager coherent after a manager is saved:
 * claim the slot when it is empty, hand it to the other manager when this one
 * is the active one and was just disabled.
 */
export async function syncActiveIndexerManager(
  type: IndexerManagerType,
  enabled: boolean,
): Promise<void> {
  const settings = await db.orm.public.MediaSettings.whereUnique({
    id: 1,
  }).first();
  if (enabled && !settings?.activeIndexerManager) {
    await db.orm.public.MediaSettings.upsert({
      create: { id: 1, activeIndexerManager: type },
      update: { activeIndexerManager: type },
      conflictOn: ["id"],
    });
  }

  if (!enabled && settings?.activeIndexerManager === type) {
    const otherType: IndexerManagerType =
      type === "jackett" ? "prowlarr" : "jackett";
    const other = await db.orm.public.Integration.where({
      type: otherType,
      enabled: true,
    }).first();
    requireRow(
      await db.orm.public.MediaSettings.whereUnique({ id: 1 }).updateFirst({
        activeIndexerManager: other ? otherType : null,
      }),
    );
  }
}
