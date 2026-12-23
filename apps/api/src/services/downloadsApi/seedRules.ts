import { db } from "@rawkoon/api/db/client";
import { listKnownIndexers } from "@rawkoon/api/services/seeding/indexerPrivacy";
import { indexerKey } from "@rawkoon/api/services/seeding/seedPolicy";
import { loadSeedContext } from "@rawkoon/api/services/seeding/seedSweep";
import { buildSeedRuleRows } from "@rawkoon/api/services/seeding/seedingView";

export async function loadSeedRuleRows() {
  const [indexers, overrides, ctx, held] = await Promise.all([
    listKnownIndexers(),
    db.orm.public.IndexerSeedRule.all(),
    loadSeedContext(),
    db.orm.public.DownloadHistory.where({ failed: false, seedReleasedAt: null })
      .where((r) => r.completedAt.isNotNull())
      .where((r) => r.torrentHash.isNotNull())
      .select("indexer", "torrentHash")
      .distinct("torrentHash")
      .all(),
  ]);
  const heldByIndexer = new Map<string, number>();
  for (const h of held) {
    const key = indexerKey(h.indexer);
    if (key) heldByIndexer.set(key, (heldByIndexer.get(key) ?? 0) + 1);
  }
  return buildSeedRuleRows(indexers, overrides, heldByIndexer, ctx);
}

/** The ILIKE pattern that matches `name` case-insensitively and nothing else: `%`, `_` and `\\` are escaped. */
const sameNameIgnoringCase = (name: string) => name.replace(/[\\%_]/g, "\\$&");

export async function saveSeedRule(
  name: string,
  rule: { ratio: number | null; seed_time_mins: number | null },
) {
  const existing = await db.orm.public.IndexerSeedRule.where((r) =>
    r.indexerName.ilike(sameNameIgnoringCase(name)),
  ).first();
  const data = { ratio: rule.ratio, seedTimeMins: rule.seed_time_mins };
  // Upsert so two concurrent first saves can't both hit the unique constraint.
  // The conflict key is the stored name, so create carries that same value.
  const indexerName = existing?.indexerName ?? name;
  return db.orm.public.IndexerSeedRule.upsert({
    create: { indexerName, ...data },
    update: data,
    conflictOn: ["indexerName"],
  });
}

export async function deleteSeedRules(name: string): Promise<number> {
  return db.orm.public.IndexerSeedRule.where((r) =>
    r.indexerName.ilike(sameNameIgnoringCase(name)),
  ).deleteAndCount();
}
