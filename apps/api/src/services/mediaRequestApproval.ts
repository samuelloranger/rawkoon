import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { createAndQueueNotification } from "@rawkoon/api/workers/notificationService";
import { APP_PATHS } from "@rawkoon/shared/constants";
import { addOrUpdateLibraryFromTmdb } from "@rawkoon/api/services/libraryFromTmdb";
import { addBookFromVolume } from "@rawkoon/api/services/books/bookLibrary";
import { getGlobalTmdbRegion } from "@rawkoon/api/utils/medias/tmdbRegion";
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
  notifyBookRequestAvailable,
  recheckRequestAvailable,
  requestTitleLabel,
} from "@rawkoon/api/services/mediaRequestNotifications";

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

/**
 * Takes a pending request before any side effect, so a concurrent decision
 * loses. False when someone else already decided it.
 */
async function claimRequest(id: number, adminId: string): Promise<boolean> {
  const claimed = await db
    .updateTable("mediaRequests")
    .set({ status: "approved", decidedById: adminId, decidedAt: new Date() })
    .where("id", "=", id)
    .where("status", "=", "pending")
    .returning("id")
    .executeTakeFirst();
  return claimed != null;
}

/** Hands a claimed request back when the approval did not go through. */
async function releaseRequest(id: number): Promise<void> {
  await db
    .updateTable("mediaRequests")
    .set({ status: "pending", decidedById: null, decidedAt: null })
    .where("id", "=", id)
    .where("status", "=", "approved")
    .execute()
    .catch((e) =>
      console.warn(`[mediaRequests] could not release request ${id}:`, e),
    );
}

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
  const found = await db
    .selectFrom("mediaRequests")
    .selectAll()
    .where("id", "=", id)
    .executeTakeFirst();
  if (!found) return { ok: false, reason: "not_found" };
  const req = found;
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
  const profile = await db
    .selectFrom("qualityProfiles")
    .select("id")
    .where("id", "=", qualityProfileId)
    .executeTakeFirst();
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
  const alreadyInLibrary = await db
    .selectFrom("libraryMedia")
    .select("id")
    .where("tmdbId", "=", req.tmdbId as number)
    .where("type", "=", req.type as "movie" | "show")
    .executeTakeFirst();

  const region = await getGlobalTmdbRegion();
  if (!(await claimRequest(id, adminId))) {
    return { ok: false, reason: "not_pending" };
  }

  let media: Awaited<ReturnType<typeof addOrUpdateLibraryFromTmdb>>;
  try {
    media = await addOrUpdateLibraryFromTmdb({
      tmdb_id: req.tmdbId as number,
      type: req.type as "movie" | "show",
      region,
      qualityProfileId,
      seasonChoice,
    });
  } catch (error) {
    await releaseRequest(id);
    throw error;
  }

  try {
    await db.transaction().execute(async (trx) => {
      await touch(trx, "libraryMedia")
        .set({ qualityProfileId })
        .where("id", "=", media.id)
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .updateTable("mediaRequests")
        .set({ qualityProfileId, libraryMediaId: media.id })
        .where("id", "=", id)
        .returning("id")
        .executeTakeFirstOrThrow();
    });
  } catch (error) {
    if (!alreadyInLibrary) {
      await db
        .deleteFrom("libraryMedia")
        .where("id", "=", media.id)
        .execute()
        .catch(() => {});
    }
    await releaseRequest(id);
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

async function notifyRequestApproved(
  requestedById: string,
  req: { title: string; year: number | null; posterUrl: string | null },
  id: number,
): Promise<void> {
  const requester = await getNotificationTarget(requestedById);
  const locale = requester?.locale ?? null;
  const label = requestTitleLabel(req.title, req.year);

  await createAndQueueNotification(
    requestedById,
    notificationCopy(locale, "requestApprovedTitle"),
    notificationCopy(locale, "requestDecidedBodyApproved", { title: label }),
    "request_decided",
    APP_PATHS.activityRequests,
    { requestId: id },
    req.posterUrl ?? undefined,
    { preferenceKey: "request_decided" },
  );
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

  const profile = await db
    .selectFrom("bookQualityProfiles")
    .select("id")
    .where("id", "=", bookQualityProfileId)
    .executeTakeFirst();
  if (!profile) return { ok: false, reason: "invalid_profile" };

  if (!(await claimRequest(req.id, adminId))) {
    return { ok: false, reason: "not_pending" };
  }

  let result: Awaited<ReturnType<typeof addBookFromVolume>>;
  try {
    result = await addBookFromVolume({
      volumeId: req.googleVolumeId,
      kinds: ["ebook", "audiobook"],
      bookQualityProfileId,
    });
  } catch (error) {
    await releaseRequest(req.id);
    throw error;
  }
  if (!result.added) {
    await releaseRequest(req.id);
    // The volume disappearing (or the provider being unavailable) between
    // request and approval isn't any of the three typed reasons above; the
    // closest honest fit is "not_found" so the route still returns a 404
    // rather than silently reporting success.
    return { ok: false, reason: "not_found" };
  }

  await db
    .updateTable("mediaRequests")
    .set({ bookQualityProfileId, libraryBookId: result.bookId })
    .where("id", "=", req.id)
    .returning("id")
    .executeTakeFirstOrThrow();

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
