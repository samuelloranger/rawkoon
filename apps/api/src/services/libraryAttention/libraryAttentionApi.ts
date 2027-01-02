import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { LIBRARY_ATTENTION_MAX_ITEMS } from "@rawkoon/api/constants/libraryGrab";
import type { LibraryAttentionKind } from "@rawkoon/shared/types";
import { performDownloadAction } from "@rawkoon/api/services/library/libraryFiles";
import { findDownloadsBehindAlert } from "@rawkoon/api/services/libraryAttention/libraryAttentionCandidates";
import {
  attentionKindPriority,
  type LibraryAttentionScopeType,
} from "@rawkoon/api/services/libraryAttention/libraryAttentionTypes";

export async function countOpenLibraryAttention(): Promise<number> {
  const { n } = await db
    .selectFrom("libraryAttentionAlerts")
    .select((eb) => eb.fn.countAll().as("n"))
    .where("status", "=", "open")
    .executeTakeFirstOrThrow();
  return Number(n);
}

export async function listOpenLibraryAttentionForApi(): Promise<{
  items: Array<{
    id: number;
    kind: LibraryAttentionKind;
    scope_type: LibraryAttentionScopeType;
    media_id: number;
    media_title: string;
    media_type: "movie" | "show";
    episode_id: number | null;
    season: number | null;
    episode_number: number | null;
    detail: string | null;
    search_attempts: number | null;
    library_status: string | null;
    download_history_id: number | null;
    grabbed_at: string | null;
    updated_at: string;
  }>;
}> {
  const rows = await db
    .selectFrom("libraryAttentionAlerts as a")
    .leftJoin("libraryMedia as m", "m.id", "a.mediaId")
    .leftJoin("libraryEpisodes as e", "e.id", "a.episodeId")
    .select([
      "a.id",
      "a.kind",
      "a.scopeType",
      "a.mediaId",
      "a.episodeId",
      "a.season",
      "a.detail",
      "a.searchAttempts",
      "a.libraryStatusSnapshot",
      "a.downloadHistoryId",
      "a.grabbedAt",
      "a.updatedAt",
      "m.title as mediaTitle",
      "m.type as mediaType",
      "e.season as episodeSeason",
      "e.episode as episodeNumber",
    ])
    .where("a.status", "=", "open")
    .orderBy("a.updatedAt", "desc")
    .limit(200)
    .execute();

  const items = rows
    .map((r) => {
      const scope = r.scopeType as LibraryAttentionScopeType;
      const season =
        scope === "season_pack"
          ? r.season
          : scope === "episode"
            ? (r.episodeSeason ?? r.season)
            : null;
      return {
        id: r.id,
        kind: r.kind as LibraryAttentionKind,
        scope_type: scope,
        media_id: r.mediaId,
        media_title: r.mediaTitle ?? "?",
        media_type: (r.mediaType ?? "movie") as "movie" | "show",
        episode_id: r.episodeId,
        season,
        episode_number: scope === "episode" ? (r.episodeNumber ?? null) : null,
        detail: r.detail,
        search_attempts: r.searchAttempts,
        library_status: r.libraryStatusSnapshot,
        download_history_id: r.downloadHistoryId,
        grabbed_at: r.grabbedAt?.toISOString() ?? null,
        updated_at: r.updatedAt.toISOString(),
      };
    })
    .sort(
      (a, b) =>
        (attentionKindPriority(a.kind) ?? 99) -
          (attentionKindPriority(b.kind) ?? 99) ||
        b.updated_at.localeCompare(a.updated_at),
    )
    .slice(0, LIBRARY_ATTENTION_MAX_ITEMS);

  return { items };
}

/** Dismisses an open alert; with `removal`, first removes every download behind it. */
export async function dismissLibraryAttentionAlert(
  alertId: number,
  removal?: { deleteFiles: boolean },
): Promise<boolean> {
  const row = await db
    .selectFrom("libraryAttentionAlerts")
    .select([
      "id",
      "status",
      "kind",
      "scopeType",
      "mediaId",
      "episodeId",
      "season",
      "downloadHistoryId",
    ])
    .where("id", "=", alertId)
    .executeTakeFirst();
  if (!row || row.status !== "open") return false;

  if (removal) {
    const ids = await findDownloadsBehindAlert(row);
    // Removing the alert's own download closes the alert, so it goes last in case another fails.
    const own = ids.filter((id) => id === row.downloadHistoryId);
    const others = ids.filter((id) => id !== row.downloadHistoryId);
    for (const id of [...others, ...own]) {
      const result = await performDownloadAction(
        row.mediaId,
        id,
        "remove",
        removal.deleteFiles,
        { keepSharedTorrent: true },
      );
      if (result !== "ok") {
        throw new Error(`Could not remove download ${id}: ${result}`);
      }
    }
  }

  await touch(db, "libraryAttentionAlerts")
    .set({ status: "dismissed", dismissedAt: new Date() })
    .where("id", "=", alertId)
    .where("status", "=", "open")
    .execute();
  return true;
}
