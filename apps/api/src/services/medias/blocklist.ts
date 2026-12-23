import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";

/** Newest blocklist entries returned to the admin blocklist screen. */
const BLOCKLIST_LIMIT = 500;

export type BlocklistSource = "auto" | "manual";

export function listBlocklistEntries(source: BlocklistSource | undefined) {
  return db.orm.public.GrabBlocklist.with((q) =>
    source === "auto" ? q.where((b) => b.kind.isNotNull()) : false,
  )
    .with((q) => source === "manual" && q.where({ kind: null }))
    .orderBy((b) => b.blockedAt.desc())
    .limit(BLOCKLIST_LIMIT)
    .all();
}

export function createBlocklistEntry(input: {
  releaseTitle: string;
  torrentHash?: string;
  indexer?: string;
  mediaId?: number;
  episodeId?: number;
  reason?: string;
}) {
  return db.orm.public.GrabBlocklist.create({
    releaseTitle: input.releaseTitle,
    torrentHash: input.torrentHash ?? null,
    indexer: input.indexer ?? null,
    mediaId: input.mediaId ?? null,
    episodeId: input.episodeId ?? null,
    reason: input.reason ?? null,
  });
}

/** Returns false when no entry has that id. */
export async function deleteBlocklistEntry(id: number): Promise<boolean> {
  const existing = await db.orm.public.GrabBlocklist.whereUnique({
    id,
  }).first();
  if (!existing) return false;
  requireRow(
    await db.orm.public.GrabBlocklist.whereUnique({ id }).deleteFirst(),
  );
  return true;
}
