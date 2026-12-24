import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { LIBRARY_ATTENTION_MAX_ITEMS } from "@rawkoon/api/constants/libraryGrab";
import type { LibraryAttentionKind } from "@rawkoon/shared/types";
import {
  attentionKindPriority,
  type LibraryAttentionScopeType,
} from "@rawkoon/api/services/libraryAttention/libraryAttentionTypes";

export async function countOpenLibraryAttention(): Promise<number> {
  const { n } = await db
    .selectFrom("library_attention_alerts")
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
    .selectFrom("library_attention_alerts as a")
    .leftJoin("library_media as m", "m.id", "a.media_id")
    .leftJoin("library_episodes as e", "e.id", "a.episode_id")
    .select([
      "a.id",
      "a.kind",
      "a.scope_type",
      "a.media_id",
      "a.episode_id",
      "a.season",
      "a.detail",
      "a.search_attempts",
      "a.library_status_snapshot",
      "a.download_history_id",
      "a.grabbed_at",
      "a.updated_at",
      "m.title as media_title",
      "m.type as media_type",
      "e.season as episode_season",
      "e.episode as episode_number",
    ])
    .where("a.status", "=", "open")
    .orderBy("a.updated_at", "desc")
    .limit(200)
    .execute();

  const items = rows
    .map((r) => {
      const scope = r.scope_type as LibraryAttentionScopeType;
      const season =
        scope === "season_pack"
          ? r.season
          : scope === "episode"
            ? (r.episode_season ?? r.season)
            : null;
      return {
        id: r.id,
        kind: r.kind as LibraryAttentionKind,
        scope_type: scope,
        media_id: r.media_id,
        media_title: r.media_title ?? "?",
        media_type: (r.media_type ?? "movie") as "movie" | "show",
        episode_id: r.episode_id,
        season,
        episode_number: scope === "episode" ? (r.episode_number ?? null) : null,
        detail: r.detail,
        search_attempts: r.search_attempts,
        library_status: r.library_status_snapshot,
        download_history_id: r.download_history_id,
        grabbed_at: r.grabbed_at?.toISOString() ?? null,
        updated_at: r.updated_at.toISOString(),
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

export async function dismissLibraryAttentionAlert(
  alertId: number,
): Promise<boolean> {
  const row = await db
    .selectFrom("library_attention_alerts")
    .select(["id", "status"])
    .where("id", "=", alertId)
    .executeTakeFirst();
  if (!row || row.status !== "open") return false;
  await touch(db, "library_attention_alerts")
    .set({ status: "dismissed", dismissed_at: new Date() })
    .where("id", "=", alertId)
    .returning("id")
    .executeTakeFirstOrThrow();
  return true;
}
