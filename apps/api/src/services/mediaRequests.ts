import { isUniqueViolation } from "@rawkoon/api/db/errors";
import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";
import { createAndQueueNotification } from "@rawkoon/api/workers/notificationService";
import { APP_PATHS } from "@rawkoon/shared/constants";
import { resolveDefaultQualityProfileId } from "@rawkoon/api/lib/defaultQualityProfile";
import { deleteCache } from "@rawkoon/api/services/cache";
import type { SeasonMode } from "@rawkoon/shared/types";
import { notificationCopy } from "@rawkoon/api/services/notification/notificationCopy";
import { getNotificationTarget } from "@rawkoon/api/services/notification/notificationPreferences";
import {
  notifyAdminsRequestPending,
  requestTitleLabel,
} from "@rawkoon/api/services/mediaRequestNotifications";
import { approveRequest } from "@rawkoon/api/services/mediaRequestApproval";

export {
  deleteLibraryBookWithRequests,
  deleteLibraryMediaWithRequests,
  deleteRequest,
} from "@rawkoon/api/services/mediaRequestDeletion";

export {
  approveRequest,
  type ApproveSeasonInput,
} from "@rawkoon/api/services/mediaRequestApproval";

export {
  notifyBookRequestAvailable,
  notifyRequestAvailable,
} from "@rawkoon/api/services/mediaRequestNotifications";

type CreateOpts =
  | {
      type: "movie" | "show";
      tmdbId: number;
      title: string;
      posterUrl: string | null;
      year: number | null;
      userId: string;
      /** The requester is an admin: approve on the spot with the default profile. */
      autoApprove?: boolean;
      /** Shows only; null = the requester made no choice. */
      seasonMode?: SeasonMode | null;
      seasons?: number[];
    }
  | {
      type: "book";
      googleVolumeId: string;
      title: string;
      author: string | null;
      posterUrl: string | null;
      year: number | null;
      userId: string;
    };

type CreateResult =
  | { ok: true; id: number; status: "pending" | "approved" }
  | { ok: false; reason: "exists_in_library" | "already_requested" };

/** The default profile an admin's own request is approved with, if one is set. */
async function defaultQualityProfileId(
  type: "movie" | "show",
): Promise<number | null> {
  const settings = await db
    .selectFrom("media_settings")
    .select([
      "default_movie_quality_profile_id as defaultMovieQualityProfileId",
      "default_show_quality_profile_id as defaultShowQualityProfileId",
    ])
    .where("id", "=", 1)
    .executeTakeFirst();
  return resolveDefaultQualityProfileId(type, settings ?? null);
}

/**
 * Approves an admin's own movie/show request right away. Falls back to a normal
 * pending request (admins notified) when no default profile is set or the
 * approval fails.
 */
async function settleMovieShowRequest(
  id: number,
  opts: Extract<CreateOpts, { type: "movie" | "show" }>,
): Promise<CreateResult> {
  if (opts.autoApprove) {
    try {
      const profileId = await defaultQualityProfileId(opts.type);
      if (profileId != null) {
        const approved = await approveRequest(id, profileId, opts.userId);
        if (approved.ok) return { ok: true, id, status: "approved" };
      }
    } catch (error) {
      // The approval may have committed before a later step threw.
      const current = await db
        .selectFrom("media_requests")
        .select("status")
        .where("id", "=", id)
        .executeTakeFirst();
      if (current?.status === "approved") {
        return { ok: true, id, status: "approved" };
      }
      console.error("[requests] auto-approve failed, left pending:", error);
    }
  }
  await notifyAdminsRequestPending(
    id,
    opts.type,
    opts.title,
    opts.year,
    opts.posterUrl,
  );
  return { ok: true, id, status: "pending" };
}

export async function createRequest(opts: CreateOpts): Promise<CreateResult> {
  if (opts.type === "book") {
    const inLibrary = await db
      .selectFrom("library_books")
      .select("id")
      .where("google_volume_id", "=", opts.googleVolumeId)
      .executeTakeFirst();
    if (inLibrary) return { ok: false, reason: "exists_in_library" };

    const dupe = await db
      .selectFrom("media_requests")
      .select(["id", "status"])
      .where("google_volume_id", "=", opts.googleVolumeId)
      .executeTakeFirst();
    if (dupe) {
      // The title isn't in the library (checked above), so an approved or
      // available request outlived a removal and reopens like a denied one.
      if (dupe.status === "pending") {
        return { ok: false, reason: "already_requested" };
      }
      const reopened = await db
        .updateTable("media_requests")
        .set({
          status: "pending",
          deny_reason: null,
          decided_by_id: null,
          decided_at: null,
          requested_by_id: opts.userId,
          created_at: new Date(),
        })
        .where("id", "=", dupe.id)
        .returning("id")
        .executeTakeFirstOrThrow();

      await notifyAdminsRequestPending(
        reopened.id,
        opts.type,
        opts.title,
        opts.year,
        opts.posterUrl,
      );

      return { ok: true, id: reopened.id, status: "pending" };
    }

    let created;
    try {
      created = await db
        .insertInto("media_requests")
        .values({
          type: opts.type,
          google_volume_id: opts.googleVolumeId,
          title: opts.title,
          author: opts.author,
          poster_url: opts.posterUrl,
          year: opts.year,
          requested_by_id: opts.userId,
          status: "pending",
        })
        .returning("id")
        .executeTakeFirstOrThrow();
    } catch (error) {
      if (isUniqueViolation(error)) {
        return { ok: false, reason: "already_requested" };
      }
      throw error;
    }

    await notifyAdminsRequestPending(
      created.id,
      opts.type,
      opts.title,
      opts.year,
      opts.posterUrl,
    );

    return { ok: true, id: created.id, status: "pending" };
  }

  const inLibrary = await db
    .selectFrom("library_media")
    .select("id")
    .where("tmdb_id", "=", opts.tmdbId)
    .where("type", "=", opts.type)
    .executeTakeFirst();
  if (inLibrary) return { ok: false, reason: "exists_in_library" };

  const dupe = await db
    .selectFrom("media_requests")
    .select(["id", "status"])
    .where("tmdb_id", "=", opts.tmdbId)
    .where("type", "=", opts.type)
    .executeTakeFirst();
  if (dupe) {
    // The title isn't in the library (checked above), so an approved or
    // available request outlived a removal and reopens like a denied one.
    if (dupe.status === "pending") {
      return { ok: false, reason: "already_requested" };
    }
    const reopened = await db
      .updateTable("media_requests")
      .set({
        status: "pending",
        deny_reason: null,
        decided_by_id: null,
        decided_at: null,
        requested_by_id: opts.userId,
        created_at: new Date(),
        season_mode: opts.seasonMode ?? null,
        seasons: opts.seasons ?? [],
      })
      .where("id", "=", dupe.id)
      .returning("id")
      .executeTakeFirstOrThrow();

    return settleMovieShowRequest(reopened.id, opts);
  }

  let created;
  try {
    created = await db
      .insertInto("media_requests")
      .values({
        tmdb_id: opts.tmdbId,
        type: opts.type,
        title: opts.title,
        poster_url: opts.posterUrl,
        year: opts.year,
        requested_by_id: opts.userId,
        status: "pending",
        season_mode: opts.seasonMode ?? null,
        seasons: opts.seasons ?? [],
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, reason: "already_requested" };
    }
    throw error;
  }

  return settleMovieShowRequest(created.id, opts);
}

export async function denyRequest(
  id: number,
  adminId: string,
  denyReason?: string,
): Promise<{ ok: true } | { ok: false; reason: "not_found" | "not_pending" }> {
  const found = await db
    .selectFrom("media_requests")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  if (!found) return { ok: false, reason: "not_found" };
  const req = camelRow(found);
  if (req.status !== "pending") return { ok: false, reason: "not_pending" };

  await db
    .updateTable("media_requests")
    .set({
      status: "denied",
      deny_reason: denyReason ?? null,
      decided_by_id: adminId,
      decided_at: new Date(),
    })
    .where("id", "=", id)
    .returning("id")
    .executeTakeFirstOrThrow();

  const requester = await getNotificationTarget(req.requestedById);
  const locale = requester?.locale ?? null;
  const label = requestTitleLabel(req.title, req.year);

  await createAndQueueNotification(
    req.requestedById,
    notificationCopy(locale, "requestDeniedTitle"),
    denyReason
      ? notificationCopy(locale, "requestDecidedBodyDenied", {
          title: label,
          reason: denyReason,
        })
      : notificationCopy(locale, "requestDecidedBodyDeniedNoReason", {
          title: label,
        }),
    "request_decided",
    APP_PATHS.activityRequests,
    { requestId: id },
    req.posterUrl ?? undefined,
    { preferenceKey: "request_decided" },
  );

  return { ok: true };
}
