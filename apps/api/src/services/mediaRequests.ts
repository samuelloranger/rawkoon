import { createAndQueueNotification } from "@rawkoon/api/workers/notificationService";
import { APP_PATHS } from "@rawkoon/shared/constants";
import { db } from "@rawkoon/api/db/client";
import { isUniqueViolation, requireRow } from "@rawkoon/api/db/errors";
import { resolveDefaultQualityProfileId } from "@rawkoon/api/lib/defaultQualityProfile";
import { addOrUpdateLibraryFromTmdb } from "@rawkoon/api/services/libraryFromTmdb";
import { addBookFromVolume } from "@rawkoon/api/services/books/bookLibrary";
import { getGlobalTmdbRegion } from "@rawkoon/api/utils/medias/tmdbRegion";
import { deleteCache } from "@rawkoon/api/services/cache";
import { queueSearchOnAdd } from "@rawkoon/api/services/searchOnAdd";
import type { SearchSkippedReason, SeasonMode } from "@rawkoon/shared/types";
import {
  resolveApprovalSeasons,
  type ResolvedSeasonChoice,
} from "@rawkoon/api/services/library/seasonMonitoring";
import { invalidateUpcomingCache } from "@rawkoon/api/utils/dashboard/tmdbUpcoming";
import { notificationCopy } from "@rawkoon/api/services/notification/notificationCopy";
import { getNotificationTarget } from "@rawkoon/api/services/notification/notificationPreferences";
import {
  notifyAdminsRequestPending,
  notifyBookRequestAvailable,
  notifyRequestApproved,
  recheckRequestAvailable,
  requestTitleLabel,
} from "@rawkoon/api/services/mediaRequestNotifications";

export {
  deleteLibraryBookWithRequests,
  deleteLibraryMediaWithRequests,
  deleteRequest,
} from "@rawkoon/api/services/mediaRequestDeletion";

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
  const settings = await db.orm.public.MediaSettings.whereUnique({
    id: 1,
  }).first();
  return resolveDefaultQualityProfileId(type, settings);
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
      const current = await db.orm.public.MediaRequest.whereUnique({
        id,
      }).first();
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
    const inLibrary = await db.orm.public.LibraryBook.where({
      googleVolumeId: opts.googleVolumeId,
    }).first();
    if (inLibrary) return { ok: false, reason: "exists_in_library" };

    const dupe = await db.orm.public.MediaRequest.where({
      googleVolumeId: opts.googleVolumeId,
    }).first();
    if (dupe) {
      // The title isn't in the library (checked above), so an approved or
      // available request outlived a removal and reopens like a denied one.
      if (dupe.status === "pending") {
        return { ok: false, reason: "already_requested" };
      }
      const reopened = requireRow(
        await db.orm.public.MediaRequest.whereUnique({
          id: dupe.id,
        }).updateFirst({
          status: "pending",
          denyReason: null,
          decidedById: null,
          decidedAt: null,
          requestedById: opts.userId,
          createdAt: new Date(),
        }),
      );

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
      created = await db.orm.public.MediaRequest.create({
        type: opts.type,
        googleVolumeId: opts.googleVolumeId,
        title: opts.title,
        author: opts.author,
        posterUrl: opts.posterUrl,
        year: opts.year,
        requestedById: opts.userId,
        status: "pending",
      });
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

  const inLibrary = await db.orm.public.LibraryMedia.where({
    tmdbId: opts.tmdbId,
    type: opts.type,
  }).first();
  if (inLibrary) return { ok: false, reason: "exists_in_library" };

  const dupe = await db.orm.public.MediaRequest.where({
    tmdbId: opts.tmdbId,
    type: opts.type,
  }).first();
  if (dupe) {
    // The title isn't in the library (checked above), so an approved or
    // available request outlived a removal and reopens like a denied one.
    if (dupe.status === "pending") {
      return { ok: false, reason: "already_requested" };
    }
    const reopened = requireRow(
      await db.orm.public.MediaRequest.whereUnique({ id: dupe.id }).updateFirst(
        {
          status: "pending",
          denyReason: null,
          decidedById: null,
          decidedAt: null,
          requestedById: opts.userId,
          createdAt: new Date(),
          seasonMode: opts.seasonMode ?? null,
          seasons: opts.seasons ?? [],
        },
      ),
    );

    return settleMovieShowRequest(reopened.id, opts);
  }

  let created;
  try {
    created = await db.orm.public.MediaRequest.create({
      tmdbId: opts.tmdbId,
      type: opts.type,
      title: opts.title,
      posterUrl: opts.posterUrl,
      year: opts.year,
      requestedById: opts.userId,
      status: "pending",
      seasonMode: opts.seasonMode ?? null,
      seasons: opts.seasons ?? [],
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, reason: "already_requested" };
    }
    throw error;
  }

  return settleMovieShowRequest(created.id, opts);
}

/** What approving a movie or show request did about the new library item. */
interface ApprovedMediaSearch {
  library_media_id: number;
  search_queued: boolean;
  search_skipped_reason: SearchSkippedReason | null;
}

export type ApproveSeasonInput = {
  seasonMode?: SeasonMode;
  seasons?: number[];
  monitorNewSeasons?: boolean;
};

export async function approveRequest(
  id: number,
  qualityProfileId: number,
  adminId: string,
  seasonInput: ApproveSeasonInput = {},
): Promise<
  | ({ ok: true } & Partial<ApprovedMediaSearch>)
  | {
      ok: false;
      reason: "not_found" | "not_pending" | "invalid_profile";
    }
  | { ok: false; reason: "invalid_seasons"; message: string }
> {
  const req = await db.orm.public.MediaRequest.whereUnique({ id }).first();
  if (!req) return { ok: false, reason: "not_found" };
  if (req.status !== "pending") return { ok: false, reason: "not_pending" };

  const hasSeasonInput = Object.values(seasonInput).some(
    (v) => v !== undefined,
  );
  if (req.type !== "show" && hasSeasonInput) {
    return {
      ok: false,
      reason: "invalid_seasons",
      message: "Season options are only valid for shows",
    };
  }

  if (req.type === "book") {
    return approveBookRequest(req, qualityProfileId, adminId);
  }

  // Validate the profile BEFORE creating the library item, so a stale/deleted
  // profile can't leave the media added (and grabbing) while the request stays
  // pending.
  const profile = await db.orm.public.QualityProfile.whereUnique({
    id: qualityProfileId,
  })
    .select("id")
    .first();
  if (!profile) return { ok: false, reason: "invalid_profile" };

  let seasonChoice: ResolvedSeasonChoice | undefined;
  if (req.type === "show") {
    const resolved = await resolveApprovalSeasons(req, seasonInput);
    if ("error" in resolved) {
      return { ok: false, reason: "invalid_seasons", message: resolved.error };
    }
    seasonChoice = resolved;
  }

  // Preserve the configured TMDB region so release dates match the normal
  // library add flow, and invalidate the same per-region upcoming cache.
  // Movie/show requests always carry a tmdbId; only book requests leave it null.
  const alreadyInLibrary = await db.orm.public.LibraryMedia.where({
    tmdbId: req.tmdbId as number,
    type: req.type as "movie" | "show",
  })
    .select("id")
    .first();

  const region = await getGlobalTmdbRegion();
  const media = await addOrUpdateLibraryFromTmdb({
    tmdb_id: req.tmdbId as number,
    type: req.type as "movie" | "show",
    region,
    qualityProfileId,
    seasonChoice,
  });

  try {
    await db.transaction(async (tx) => {
      requireRow(
        await tx.orm.public.LibraryMedia.whereUnique({
          id: media.id,
        }).updateFirst({ qualityProfileId }),
      );
      requireRow(
        await tx.orm.public.MediaRequest.whereUnique({ id }).updateFirst({
          status: "approved",
          qualityProfileId,
          libraryMediaId: media.id,
          decidedById: adminId,
          decidedAt: new Date(),
        }),
      );
    });
  } catch (error) {
    if (!alreadyInLibrary) {
      await db.orm.public.LibraryMedia.whereUnique({ id: media.id })
        .deleteFirst()
        .catch(() => {});
    }
    throw error;
  }
  await invalidateUpcomingCache(region);
  const outcome = await queueSearchOnAdd(media);
  const approved = {
    ok: true as const,
    library_media_id: media.id,
    search_queued: outcome.search_queued,
    search_skipped_reason: outcome.search_skipped_reason,
  };

  // Deciding your own request needs no "approved" notification.
  if (adminId !== req.requestedById) {
    // The approval is committed; a failed notification must not skip the recheck below.
    await notifyRequestApproved(req.requestedById, req, id).catch((e) =>
      console.warn(
        `[mediaRequests] approved notification failed for request ${id}:`,
        e,
      ),
    );
  }
  // Already downloaded titles never fire a completion event, so check now.
  await recheckRequestAvailable(media.id);
  return approved;
}

/**
 * Book counterpart to the movie/show branch of approveRequest: routes through
 * addBookFromVolume — the same add path a person uses from the books search
 * screen — instead of the TMDB grab flow, then links the resulting book back
 * onto the request the way libraryMediaId links a movie/show.
 *
 * The incoming qualityProfileId is a BookQualityProfile id here, not a
 * QualityProfile id — same request-body field, request-type-scoped meaning
 * (see ApproveMediaRequestBody). Design ambiguity, resolved minimally: one
 * profile is applied to both edition kinds (ebook + audiobook) since a
 * request captures no format preference; a "both"-kind profile is the
 * natural real-world choice here.
 */
async function approveBookRequest(
  req: {
    id: number;
    googleVolumeId: string | null;
    title: string;
    year: number | null;
    posterUrl: string | null;
    requestedById: string;
  },
  bookQualityProfileId: number,
  adminId: string,
): Promise<
  | { ok: true }
  | { ok: false; reason: "not_found" | "not_pending" | "invalid_profile" }
> {
  if (!req.googleVolumeId) return { ok: false, reason: "not_found" };

  const profile = await db.orm.public.BookQualityProfile.whereUnique({
    id: bookQualityProfileId,
  })
    .select("id")
    .first();
  if (!profile) return { ok: false, reason: "invalid_profile" };

  const result = await addBookFromVolume({
    volumeId: req.googleVolumeId,
    kinds: ["ebook", "audiobook"],
    bookQualityProfileId,
  });
  if (!result.added) {
    // The volume disappearing (or the provider being unavailable) between
    // request and approval isn't any of the three typed reasons above; the
    // closest honest fit is "not_found" so the route still returns a 404
    // rather than silently reporting success.
    return { ok: false, reason: "not_found" };
  }

  requireRow(
    await db.orm.public.MediaRequest.whereUnique({ id: req.id }).updateFirst({
      status: "approved",
      bookQualityProfileId,
      libraryBookId: result.bookId,
      decidedById: adminId,
      decidedAt: new Date(),
    }),
  );

  // The approval is committed; a failed notification must not skip the recheck below.
  await notifyRequestApproved(req.requestedById, req, req.id).catch((e) =>
    console.warn(
      `[mediaRequests] approved notification failed for request ${req.id}:`,
      e,
    ),
  );

  // A book already on disk never fires a completion event, so check now.
  await notifyBookRequestAvailable(result.bookId);
  return { ok: true };
}

export async function denyRequest(
  id: number,
  adminId: string,
  denyReason?: string,
): Promise<{ ok: true } | { ok: false; reason: "not_found" | "not_pending" }> {
  const req = await db.orm.public.MediaRequest.whereUnique({ id }).first();
  if (!req) return { ok: false, reason: "not_found" };
  if (req.status !== "pending") return { ok: false, reason: "not_pending" };

  requireRow(
    await db.orm.public.MediaRequest.whereUnique({ id }).updateFirst({
      status: "denied",
      denyReason: denyReason ?? null,
      decidedById: adminId,
      decidedAt: new Date(),
    }),
  );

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
