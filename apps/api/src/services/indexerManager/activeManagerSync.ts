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
    .selectFrom("mediaSettings")
    .selectAll()
    .where("id", "=", 1)
    .executeTakeFirst();
  if (enabled && !settings?.activeIndexerManager) {
    const now = new Date();
    await db
      .insertInto("mediaSettings")
      .values({ id: 1, activeIndexerManager: type, updatedAt: now })
      .onConflict((oc) =>
        oc.column("id").doUpdateSet({
          activeIndexerManager: type,
          updatedAt: now,
        }),
      )
      .execute();
  }

  if (!enabled && settings?.activeIndexerManager === type) {
    const otherType: IndexerManagerType =
      type === "jackett" ? "prowlarr" : "jackett";
    const other = await db
      .selectFrom("integrations")
      .select("id")
      .where("type", "=", otherType)
      .where("enabled", "=", true)
      .limit(1)
      .executeTakeFirst();
    await touch(db, "mediaSettings")
      .set({ activeIndexerManager: other ? otherType : null })
      .where("id", "=", 1)
      .returning("id")
      .executeTakeFirstOrThrow();
  }
}
