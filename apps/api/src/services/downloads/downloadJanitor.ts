import { db } from "@rawkoon/api/db/kysely";
import { toColumns } from "@rawkoon/api/db/rows";
import { resolveActiveAdapter } from "@rawkoon/api/services/downloadClient/registry";
import type { DownloadClientAdapter } from "@rawkoon/api/services/downloadClient/types";
import {
  type DownloadRef,
  failDownload,
} from "@rawkoon/api/services/downloads/downloadOutcome";
import {
  findBlockedFile,
  isRawkoonOwned,
  sharesContentPath,
} from "@rawkoon/api/services/seeding/seedPolicy";
import type { SeedReleaseReason } from "@rawkoon/shared/types";

export type RejectKind = "stalled" | "malware" | "import_rejected";
export type RejectableDownload = DownloadRef & {
  isUpgrade?: boolean;
  torrentHash: string | null;
  releaseTitle: string;
  indexer: string | null;
};

export interface JanitorDeps {
  failDownload: (dh: DownloadRef, reason: string) => Promise<void>;
  createBlocklist: (data: {
    torrentHash: string | null;
    releaseTitle: string;
    indexer: string | null;
    mediaId: number | null;
    episodeId: number | null;
    kind: RejectKind;
    reason: string;
  }) => Promise<void>;
  hashInUseByOthers: (hash: string, excludeId: number) => Promise<boolean>;
  stampReleased: (
    id: number,
    reason: SeedReleaseReason,
    bytes: bigint | null,
  ) => Promise<void>;
  resolveAdapter: () => Promise<DownloadClientAdapter | null>;
  /** Record why the row was rejected, even if its torrent cannot be removed. */
  markRejected: (id: number, kind: RejectKind) => Promise<void>;
}

const defaultDeps: JanitorDeps = {
  failDownload,
  createBlocklist: async (data) => {
    await db.insertInto("grab_blocklist").values(toColumns(data)).execute();
  },
  hashInUseByOthers: async (hash, excludeId) => {
    const { protectedHashes } = await import(
      "@rawkoon/api/services/seeding/seedSweep"
    );
    return (await protectedHashes([hash], [excludeId])).size > 0;
  },
  stampReleased: async (id, reason, bytes) => {
    await db
      .updateTable("download_history")
      .set({
        seed_released_at: new Date(),
        seed_release_reason: reason,
        seed_released_bytes: bytes,
      })
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
  },
  resolveAdapter: async () => (await resolveActiveAdapter())?.adapter ?? null,
  markRejected: async (id, kind) => {
    await db
      .updateTable("download_history")
      .set({ seed_release_reason: kind })
      .where("id", "=", id)
      .returning("id")
      .executeTakeFirstOrThrow();
  },
};

/** Condemn a release: fail the row, blocklist it so search skips it, and clear it from the client. */
export async function rejectRelease(
  dh: RejectableDownload,
  kind: RejectKind,
  reason: string,
  deps: JanitorDeps = defaultDeps,
): Promise<void> {
  const hash = dh.torrentHash?.trim().toLowerCase() || null;
  await deps.failDownload(dh, reason);
  await deps.createBlocklist({
    torrentHash: hash,
    releaseTitle: dh.releaseTitle,
    indexer: dh.indexer,
    mediaId: dh.mediaId,
    episodeId: dh.episodeId,
    kind,
    reason: `auto: ${kind} — ${reason}`,
  });
  await deps.markRejected(dh.id, kind);
  if (!hash) return;
  // Never pull a torrent from a live sibling row, or one the user added (adopted).
  if (await deps.hashInUseByOthers(hash, dh.id)) return;
  const adapter = await deps.resolveAdapter();
  if (!adapter) return;
  try {
    const torrents = await adapter.listTorrents();
    const torrent = torrents.find((t) => t.hash.toLowerCase() === hash);
    if (!torrent) {
      await deps.stampReleased(dh.id, kind, null);
      return;
    }
    // Not Rawkoon's to remove; the row keeps its rejection reason.
    if (!isRawkoonOwned(torrent)) return;
    await adapter.remove(torrent.hash, !sharesContentPath(torrent, torrents));
    await deps.stampReleased(dh.id, kind, BigInt(torrent.sizeBytes));
  } catch (error) {
    console.warn(
      `[downloadJanitor] could not remove rejected torrent ${hash}:`,
      error,
    );
  }
}

/** The first blocked file in a torrent, or null when clean or metadata is not known yet. */
export async function findBlockedFileInTorrent(
  hash: string,
  extensions: readonly string[],
  adapter: Pick<DownloadClientAdapter, "listFiles">,
): Promise<string | null> {
  if (extensions.length === 0) return null;
  const files = await adapter.listFiles(hash).catch(() => null);
  return files ? findBlockedFile(files, extensions) : null;
}
