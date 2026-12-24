import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";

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
  const settings = await db
    .selectFrom("media_settings")
    .selectAll()
    .where("id", "=", 1)
    .executeTakeFirst();
  if (enabled && !settings?.active_indexer_manager) {
    const now = new Date();
    await db
      .insertInto("media_settings")
      .values({ id: 1, active_indexer_manager: type, updated_at: now })
      .onConflict((oc) =>
        oc.column("id").doUpdateSet({
          active_indexer_manager: type,
          updated_at: now,
        }),
      )
      .execute();
  }

  if (!enabled && settings?.active_indexer_manager === type) {
    const otherType: IndexerManagerType =
      type === "jackett" ? "prowlarr" : "jackett";
    const other = await db
      .selectFrom("integrations")
      .select("id")
      .where("type", "=", otherType)
      .where("enabled", "=", true)
      .limit(1)
      .executeTakeFirst();
    await touch(db, "media_settings")
      .set({ active_indexer_manager: other ? otherType : null })
      .where("id", "=", 1)
      .returning("id")
      .executeTakeFirstOrThrow();
  }
}
