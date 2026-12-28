import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";
import { listKnownIndexers } from "@rawkoon/api/services/seeding/indexerPrivacy";
import { indexerKey } from "@rawkoon/api/services/seeding/seedPolicy";
import { loadSeedContext } from "@rawkoon/api/services/seeding/seedSweep";
import { buildSeedRuleRows } from "@rawkoon/api/services/seeding/seedingView";

export async function loadSeedRuleRows() {
  const [indexers, overrides, ctx, held] = await Promise.all([
    listKnownIndexers(),
    db.selectFrom("indexer_seed_rule").selectAll().execute(),
    loadSeedContext(),
    db
      .selectFrom("download_history")
      .select(["indexer", "torrent_hash as torrentHash"])
      .where("completed_at", "is not", null)
      .where("failed", "=", false)
      .where("seed_released_at", "is", null)
      .where("torrent_hash", "is not", null)
      .execute(),
  ]);
  // Keeps the first row per hash in scan order, as Prisma's `distinct` did.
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
  return buildSeedRuleRows(
    indexers,
    overrides.map((o) => camelRow(o)),
    heldByIndexer,
    ctx,
  );
}

export async function saveSeedRule(
  name: string,
  rule: { ratio: number | null; seed_time_mins: number | null },
) {
  const existing = await db
    .selectFrom("indexer_seed_rule")
    .select("indexer_name")
    // ilike, as the old insensitive equals (wildcards included).
    .where("indexer_name", "ilike", name)
    .limit(1)
    .executeTakeFirst();
  const data = { ratio: rule.ratio, seed_time_mins: rule.seed_time_mins };
  const updatedAt = new Date();
  if (existing) {
    const updated = await touch(db, "indexer_seed_rule")
      .set(data)
      .where("indexer_name", "=", existing.indexer_name)
      .returningAll()
      .executeTakeFirst();
    if (updated) return camelRow(updated);
  }
  // Upsert so two concurrent first saves can't both hit the unique constraint.
  return camelRow(
    await db
      .insertInto("indexer_seed_rule")
      .values({ indexer_name: name, ...data, updated_at: updatedAt })
      .onConflict((oc) =>
        oc
          .column("indexer_name")
          .doUpdateSet({ ...data, updated_at: updatedAt }),
      )
      .returningAll()
      .executeTakeFirstOrThrow(),
  );
}

export async function deleteSeedRules(name: string): Promise<number> {
  const res = await db
    .deleteFrom("indexer_seed_rule")
    // ilike, as the old insensitive equals (wildcards included).
    .where("indexer_name", "ilike", name)
    .executeTakeFirstOrThrow();
  return Number(res.numDeletedRows);
}
