import { db } from "@rawkoon/api/db/kysely";
import type { SeedReleaseReason } from "@rawkoon/shared/types";

/** Settings and overrides are read whole: the callers need most of their columns. */
export async function selectSeedSettings() {
  const row = await db
    .selectFrom("mediaSettings")
    .selectAll()
    .where("id", "=", 1)
    .executeTakeFirst();
  return row ?? null;
}

export async function selectSeedOverrides() {
  const rows = await db.selectFrom("indexerSeedRule").selectAll().execute();
  return rows;
}

export async function selectSweepEnabled(): Promise<boolean> {
  return (
    (
      await db
        .selectFrom("mediaSettings")
        .select("seedSweepEnabled")
        .where("id", "=", 1)
        .executeTakeFirst()
    )?.seedSweepEnabled ?? false
  );
}

/** Unreleased rows of finished grabs. An empty hash means every such row. */
export function selectSweepCandidates(hash: string | undefined) {
  return (
    db
      .selectFrom("downloadHistory")
      .select([
        "id",
        "torrentHash",
        "indexer",
        "postProcessError",
        "postProcessDestinationPath",
        "postProcessSkipReason",
      ])
      .where("completedAt", "is not", null)
      .where("failed", "=", false)
      .where("seedReleasedAt", "is", null)
      // ilike, not lower() =: the old insensitive equals compiled to ILIKE, wildcards included.
      .where((eb) =>
        hash
          ? eb("torrentHash", "ilike", hash)
          : eb("torrentHash", "is not", null),
      )
      .execute()
  );
}

export async function selectPendingTorrentHashes(): Promise<string[]> {
  const rows = await db
    .selectFrom("downloadHistory")
    .select("torrentHash")
    .where("completedAt", "is", null)
    .where("failed", "=", false)
    .where("torrentHash", "is not", null)
    .execute();
  return rows.flatMap((r) => (r.torrentHash ? [r.torrentHash] : []));
}

export async function stampReleasedRows(
  rowIds: number[],
  reason: SeedReleaseReason,
  bytes: bigint | null,
): Promise<void> {
  await db
    .updateTable("downloadHistory")
    .set({
      seedReleasedAt: new Date(),
      seedReleaseReason: reason,
      seedReleasedBytes: bytes,
    })
    .where("id", "in", rowIds)
    .execute();
}

export async function markRowsAbandoned(ids: number[]): Promise<void> {
  await db
    .updateTable("downloadHistory")
    .set({
      failed: true,
      failReason: "Removed from library",
      seedReleasedAt: new Date(),
      seedReleaseReason: "manual",
    })
    .where("id", "in", ids)
    .execute();
}

/** Raw torrent hashes of rows that still hold the torrent; the caller lowercases them. */
export async function selectProtectedTorrentHashes(
  hashes: string[],
  excludeIds: number[],
): Promise<string[]> {
  const rows = await db
    .selectFrom("downloadHistory")
    .select("torrentHash")
    .where((eb) =>
      eb.and([
        eb.or(hashes.map((h) => eb("torrentHash", "ilike", h))),
        eb.or([
          eb.and([
            eb("id", "not in", excludeIds),
            eb("failed", "=", false),
            eb("seedReleasedAt", "is", null),
          ]),
          eb("seedReleaseReason", "=", "adopted"),
        ]),
      ]),
    )
    .execute();
  return rows.flatMap((r) => (r.torrentHash ? [r.torrentHash] : []));
}
