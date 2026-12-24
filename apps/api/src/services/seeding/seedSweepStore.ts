import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";
import type { SeedReleaseReason } from "@rawkoon/shared/types";

/** Settings and overrides are read whole: the callers need most of their columns. */
export async function selectSeedSettings() {
  const row = await db
    .selectFrom("media_settings")
    .selectAll()
    .where("id", "=", 1)
    .executeTakeFirst();
  return row ? camelRow(row) : null;
}

export async function selectSeedOverrides() {
  const rows = await db.selectFrom("indexer_seed_rule").selectAll().execute();
  return rows.map((row) => camelRow(row));
}

export async function selectSweepEnabled(): Promise<boolean> {
  return (
    (
      await db
        .selectFrom("media_settings")
        .select("seed_sweep_enabled")
        .where("id", "=", 1)
        .executeTakeFirst()
    )?.seed_sweep_enabled ?? false
  );
}

/** Unreleased rows of finished grabs. An empty hash means every such row. */
export function selectSweepCandidates(hash: string | undefined) {
  return db
    .selectFrom("download_history")
    .select([
      "id",
      "torrent_hash as torrentHash",
      "indexer",
      "post_process_error as postProcessError",
      "post_process_destination_path as postProcessDestinationPath",
      "post_process_skip_reason as postProcessSkipReason",
    ])
    .where("completed_at", "is not", null)
    .where("failed", "=", false)
    .where("seed_released_at", "is", null)
    .where((eb) =>
      hash
        ? eb(
            eb.fn("lower", ["torrent_hash"]),
            "=",
            eb.fn("lower", [eb.val(hash)]),
          )
        : eb("torrent_hash", "is not", null),
    )
    .execute();
}

export async function selectPendingTorrentHashes(): Promise<string[]> {
  const rows = await db
    .selectFrom("download_history")
    .select("torrent_hash")
    .where("completed_at", "is", null)
    .where("failed", "=", false)
    .where("torrent_hash", "is not", null)
    .execute();
  return rows.flatMap((r) => (r.torrent_hash ? [r.torrent_hash] : []));
}

export async function stampReleasedRows(
  rowIds: number[],
  reason: SeedReleaseReason,
  bytes: bigint | null,
): Promise<void> {
  await db
    .updateTable("download_history")
    .set({
      seed_released_at: new Date(),
      seed_release_reason: reason,
      seed_released_bytes: bytes,
    })
    .where("id", "in", rowIds)
    .execute();
}

export async function markRowsAbandoned(ids: number[]): Promise<void> {
  await db
    .updateTable("download_history")
    .set({
      failed: true,
      fail_reason: "Removed from library",
      seed_released_at: new Date(),
      seed_release_reason: "manual",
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
    .selectFrom("download_history")
    .select("torrent_hash")
    .where((eb) =>
      eb.and([
        eb.or(
          hashes.map((h) =>
            eb(
              eb.fn("lower", ["torrent_hash"]),
              "=",
              eb.fn("lower", [eb.val(h)]),
            ),
          ),
        ),
        eb.or([
          eb.and([
            eb("id", "not in", excludeIds),
            eb("failed", "=", false),
            eb("seed_released_at", "is", null),
          ]),
          eb("seed_release_reason", "=", "adopted"),
        ]),
      ]),
    )
    .execute();
  return rows.flatMap((r) => (r.torrent_hash ? [r.torrent_hash] : []));
}
