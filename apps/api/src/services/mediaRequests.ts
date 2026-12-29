import { isUniqueViolation } from "@rawkoon/api/db/errors";
import { db } from "@rawkoon/api/db/kysely";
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
import { unclaimed } from "@rawkoon/api/services/mediaRequestClaim";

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
    .selectFrom("mediaSettings")
    .select(["defaultMovieQualityProfileId", "defaultShowQualityProfileId"])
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
        .selectFrom("mediaRequests")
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
      .selectFrom("libraryBooks")
      .select("id")
      .where("googleVolumeId", "=", opts.googleVolumeId)
      .executeTakeFirst();
    if (inLibrary) return { ok: false, reason: "exists_in_library" };

    const dupe = await db
      .selectFrom("mediaRequests")
      .select(["id", "status"])
      .where("googleVolumeId", "=", opts.googleVolumeId)
      .executeTakeFirst();
    if (dupe) {
      // The title isn't in the library (checked above), so an approved or
      // available request outlived a removal and reopens like a denied one.
      if (dupe.status === "pending") {
        return { ok: false, reason: "already_requested" };
      }
      const reopened = await db
        .updateTable("mediaRequests")
        .set({
          status: "pending",
          denyReason: null,
          decidedById: null,
          decidedAt: null,
          requestedById: opts.userId,
          createdAt: new Date(),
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
        .insertInto("mediaRequests")
        .values({
          type: opts.type,
          googleVolumeId: opts.googleVolumeId,
          title: opts.title,
          author: opts.author,
          posterUrl: opts.posterUrl,
          year: opts.year,
          requestedById: opts.userId,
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
    .selectFrom("libraryMedia")
    .select("id")
    .where("tmdbId", "=", opts.tmdbId)
    .where("type", "=", opts.type)
    .executeTakeFirst();
  if (inLibrary) return { ok: false, reason: "exists_in_library" };

  const dupe = await db
    .selectFrom("mediaRequests")
    .select(["id", "status"])
    .where("tmdbId", "=", opts.tmdbId)
    .where("type", "=", opts.type)
    .executeTakeFirst();
  if (dupe) {
    // The title isn't in the library (checked above), so an approved or
    // available request outlived a removal and reopens like a denied one.
    if (dupe.status === "pending") {
      return { ok: false, reason: "already_requested" };
    }
    const reopened = await db
      .updateTable("mediaRequests")
      .set({
        status: "pending",
        denyReason: null,
        decidedById: null,
        decidedAt: null,
        requestedById: opts.userId,
        createdAt: new Date(),
        seasonMode: opts.seasonMode ?? null,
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
      .insertInto("mediaRequests")
      .values({
        tmdbId: opts.tmdbId,
        type: opts.type,
        title: opts.title,
        posterUrl: opts.posterUrl,
        year: opts.year,
        requestedById: opts.userId,
        status: "pending",
        seasonMode: opts.seasonMode ?? null,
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
    .selectFrom("mediaRequests")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  if (!found) return { ok: false, reason: "not_found" };
  const req = found;
  if (req.status !== "pending") return { ok: false, reason: "not_pending" };

  // Conditional, so an approval that claimed or finished since the read wins.
  const denied = await db
    .updateTable("mediaRequests")
    .set({
      status: "denied",
      denyReason: denyReason ?? null,
      decidedById: adminId,
      decidedAt: new Date(),
    })
    .where("id", "=", id)
    .where("status", "=", "pending")
    .where(unclaimed)
    .returning("id")
    .executeTakeFirst();
  if (!denied) return { ok: false, reason: "not_pending" };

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
