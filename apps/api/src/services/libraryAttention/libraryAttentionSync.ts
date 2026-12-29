import type { ExpressionBuilder } from "kysely";
import { isUniqueViolation } from "@rawkoon/api/db/errors";
import { db } from "@rawkoon/api/db/kysely";
import { equals } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";
import type { DB } from "@rawkoon/api/db/types";
import { buildAttentionCandidates } from "@rawkoon/api/services/libraryAttention/libraryAttentionCandidates";
import type { AttentionCandidate } from "@rawkoon/api/services/libraryAttention/libraryAttentionTypes";
import {
  alertStillValidFromContext,
  buildValidationContext,
} from "@rawkoon/api/services/libraryAttention/libraryAttentionSyncValidation";

type Alias = "libraryAttentionAlerts";

function matchOpenAlertWhere(c: AttentionCandidate) {
  return (eb: ExpressionBuilder<DB, Alias>) =>
    eb.and([
      eb("status", "=", "open"),
      eb("mediaId", "=", c.media_id),
      eb("kind", "=", c.kind),
      eb("scopeType", "=", c.scope_type),
      eb("episodeId", equals(c.episode_id), c.episode_id ?? null),
      eb("season", equals(c.season), c.season ?? null),
    ]);
}

const openAlertRows = () =>
  db
    .selectFrom("libraryAttentionAlerts")
    .select([
      "id",
      "kind",
      "scopeType",
      "mediaId",
      "episodeId",
      "season",
      "downloadHistoryId",
    ])
    .where("status", "=", "open");

export async function syncLibraryAttentionAlerts(): Promise<{
  created: number;
  updated: number;
  resolved: number;
}> {
  const [candidates, existingOpenAlerts] = await Promise.all([
    buildAttentionCandidates(),
    openAlertRows().execute(),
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
      await touch(db, "libraryAttentionAlerts")
        .set(data)
        .where("id", "=", existing.id)
        .returning("id")
        .executeTakeFirstOrThrow();
      updated++;
    } else {
      try {
        await db
          .insertInto("libraryAttentionAlerts")
          .values({
            mediaId: c.media_id,
            episodeId: c.episode_id,
            season: c.season,
            scopeType: c.scope_type,
            kind: c.kind,
            status: "open",
            ...data,
            updatedAt: new Date(),
          })
          .execute();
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
        const existing2 = await db
          .selectFrom("libraryAttentionAlerts")
          .select("id")
          .where(matchOpenAlertWhere(c))
          .limit(1)
          .executeTakeFirst();
        if (existing2) {
          await touch(db, "libraryAttentionAlerts")
            .set(data)
            .where("id", "=", existing2.id)
            .returning("id")
            .executeTakeFirstOrThrow();
          updated++;
        }
      }
    }
  }

  // Re-fetch open alerts so downloadHistoryId reflects any updates made in the upsert loop above
  const currentOpenAlerts = await openAlertRows().execute();

  // Pre-fetch all referenced data in parallel, then check validity with no DB queries
  const ctx = await buildValidationContext(currentOpenAlerts);
  const toResolve = currentOpenAlerts
    .filter((row) => !alertStillValidFromContext(row, ctx))
    .map((row) => row.id);

  if (toResolve.length > 0) {
    await touch(db, "libraryAttentionAlerts")
      .set({ status: "resolved_auto", resolvedAt: new Date() })
      .where("id", "in", toResolve)
      .execute();
  }

  return { created, updated, resolved: toResolve.length };
}
