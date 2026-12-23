import { db } from "@rawkoon/api/db/client";
import { isUniqueViolation, requireRow } from "@rawkoon/api/db/errors";
import { buildAttentionCandidates } from "@rawkoon/api/services/libraryAttention/libraryAttentionCandidates";
import type { AttentionCandidate } from "@rawkoon/api/services/libraryAttention/libraryAttentionTypes";
import {
  alertStillValidFromContext,
  buildValidationContext,
} from "@rawkoon/api/services/libraryAttention/libraryAttentionSyncValidation";

function matchOpenAlertWhere(c: AttentionCandidate) {
  return {
    status: "open" as const,
    mediaId: c.media_id,
    kind: c.kind,
    scopeType: c.scope_type,
    episodeId: c.episode_id ?? null,
    season: c.season ?? null,
  };
}

export async function syncLibraryAttentionAlerts(): Promise<{
  created: number;
  updated: number;
  resolved: number;
}> {
  const [candidates, existingOpenAlerts] = await Promise.all([
    buildAttentionCandidates(),
    db.orm.public.LibraryAttentionAlert.where({ status: "open" })
      .select(
        "id",
        "kind",
        "scopeType",
        "mediaId",
        "episodeId",
        "season",
        "downloadHistoryId",
      )
      .all(),
  ]);

  // Map for O(1) upsert lookups — eliminates N findFirst queries
  const alertKey = (r: {
    mediaId: number;
    kind: string;
    scopeType: string;
    episodeId: number | null;
    season: number | null;
  }) =>
    `${r.mediaId}|${r.kind}|${r.scopeType}|${r.episodeId ?? ""}|${r.season ?? ""}`;
  const existingMap = new Map(existingOpenAlerts.map((a) => [alertKey(a), a]));

  let created = 0;
  let updated = 0;

  for (const c of candidates) {
    const key = alertKey({
      mediaId: c.media_id,
      kind: c.kind,
      scopeType: c.scope_type,
      episodeId: c.episode_id ?? null,
      season: c.season ?? null,
    });
    const existing = existingMap.get(key);

    const data = {
      detail: c.detail,
      downloadHistoryId: c.download_history_id,
      searchAttempts: c.search_attempts,
      grabbedAt: c.grabbed_at,
      libraryStatusSnapshot: c.library_status,
    };

    if (existing) {
      requireRow(
        await db.orm.public.LibraryAttentionAlert.whereUnique({
          id: existing.id,
        }).updateFirst(data),
      );
      updated++;
    } else {
      try {
        await db.orm.public.LibraryAttentionAlert.create({
          mediaId: c.media_id,
          episodeId: c.episode_id,
          season: c.season,
          scopeType: c.scope_type,
          kind: c.kind,
          status: "open",
          ...data,
        });
        created++;
        try {
          const { notifyAdminsLibraryAttentionAlert } = await import(
            "@rawkoon/api/workers/notifyLibraryEvents"
          );
          await notifyAdminsLibraryAttentionAlert({
            mediaId: c.media_id,
            episodeId: c.episode_id,
            season: c.season,
            detail: c.detail ?? "Library attention required",
          });
        } catch (e) {
          console.warn("[libraryAttention] notification failed:", e);
        }
      } catch (e) {
        if (!isUniqueViolation(e)) {
          console.error(
            "[libraryAttention] create failed (non-unique-violation):",
            e,
          );
          throw e;
        }
        // Race condition: fell back to find + update
        const where = matchOpenAlertWhere(c);
        const existing2 =
          await db.orm.public.LibraryAttentionAlert.where(where).first();
        if (existing2) {
          requireRow(
            await db.orm.public.LibraryAttentionAlert.whereUnique({
              id: existing2.id,
            }).updateFirst(data),
          );
          updated++;
        }
      }
    }
  }

  // Re-fetch open alerts so downloadHistoryId reflects any updates made in the upsert loop above
  const currentOpenAlerts = await db.orm.public.LibraryAttentionAlert.where({
    status: "open",
  })
    .select(
      "id",
      "kind",
      "scopeType",
      "mediaId",
      "episodeId",
      "season",
      "downloadHistoryId",
    )
    .all();

  // Pre-fetch all referenced data in parallel, then check validity with no DB queries
  const ctx = await buildValidationContext(currentOpenAlerts);
  const toResolve = currentOpenAlerts
    .filter((row) => !alertStillValidFromContext(row, ctx))
    .map((row) => row.id);

  if (toResolve.length > 0) {
    await db.orm.public.LibraryAttentionAlert.where((a) =>
      a.id.in(toResolve),
    ).updateAndCount({ status: "resolved_auto", resolvedAt: new Date() });
  }

  return { created, updated, resolved: toResolve.length };
}
