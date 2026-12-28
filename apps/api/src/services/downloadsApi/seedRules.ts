import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { listKnownIndexers } from "@rawkoon/api/services/seeding/indexerPrivacy";
import { indexerKey } from "@rawkoon/api/services/seeding/seedPolicy";
import { loadSeedContext } from "@rawkoon/api/services/seeding/seedSweep";
import { buildSeedRuleRows } from "@rawkoon/api/services/seeding/seedingView";

export async function loadSeedRuleRows() {
  const [indexers, overrides, ctx, held] = await Promise.all([
    listKnownIndexers(),
    db.selectFrom("indexerSeedRule").selectAll().execute(),
    loadSeedContext(),
    db
      .selectFrom("downloadHistory")
      .select(["indexer", "torrentHash"])
      .where("completedAt", "is not", null)
      .where("failed", "=", false)
      .where("seedReleasedAt", "is", null)
      .where("torrentHash", "is not", null)
      .execute(),
  ]);
  // Keeps the first row per hash in scan order.
  const firstPerHash = new Set<string>();
  const heldRows = held.filter((h) => {
    const key = h.torrentHash ?? "";
    if (firstPerHash.has(key)) return false;
    firstPerHash.add(key);
    return true;
  });
  const heldByIndexer = new Map<string, number>();
  for (const h of heldRows) {
    const key = indexerKey(h.indexer);
    if (key) heldByIndexer.set(key, (heldByIndexer.get(key) ?? 0) + 1);
  }
  return buildSeedRuleRows(indexers, overrides, heldByIndexer, ctx);
}

export async function saveSeedRule(
  name: string,
  rule: { ratio: number | null; seed_time_mins: number | null },
) {
  const existing = await db
    .selectFrom("indexerSeedRule")
    .select("indexerName")
    // ilike, as the old insensitive equals (wildcards included).
    .where("indexerName", "ilike", name)
    .limit(1)
    .executeTakeFirst();
  const data = { ratio: rule.ratio, seedTimeMins: rule.seed_time_mins };
  const updatedAt = new Date();
  if (existing) {
    const updated = await touch(db, "indexerSeedRule")
      .set(data)
      .where("indexerName", "=", existing.indexerName)
      .returningAll()
      .executeTakeFirst();
    if (updated) return updated;
  }
  // Upsert so two concurrent first saves can't both hit the unique constraint.
  return await db
    .insertInto("indexerSeedRule")
    .values({ indexerName: name, ...data, updatedAt })
    .onConflict((oc) =>
      oc.column("indexerName").doUpdateSet({ ...data, updatedAt }),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function deleteSeedRules(name: string): Promise<number> {
  const res = await db
    .deleteFrom("indexerSeedRule")
    // ilike, as the old insensitive equals (wildcards included).
    .where("indexerName", "ilike", name)
    .executeTakeFirstOrThrow();
  return Number(res.numDeletedRows);
}
