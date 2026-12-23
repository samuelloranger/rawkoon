import { APP_PATHS } from "@rawkoon/shared/constants";
import { db } from "@rawkoon/api/db/client";
import { allAiredEpisodesDownloaded } from "@rawkoon/api/services/library/showAvailability";
import { createAndQueueNotification } from "@rawkoon/api/workers/notificationService";
import { notifyAdmins } from "@rawkoon/api/services/notification/notifyAdmins";
import { getNotificationTarget } from "@rawkoon/api/services/notification/notificationPreferences";
import { notificationCopy } from "@rawkoon/api/services/notification/notificationCopy";
import { buildLibraryNotificationUrl } from "@rawkoon/shared/utils";

type RequestKind = "movie" | "show" | "book";

function requestKindLabel(
  locale: string | null | undefined,
  type: RequestKind,
): string {
  return notificationCopy(
    locale,
    type === "movie"
      ? "mediaKindMovie"
      : type === "show"
        ? "mediaKindShow"
        : "mediaKindBook",
  );
}

export function requestTitleLabel(title: string, year: number | null): string {
  return year ? `${title} (${year})` : title;
}

export async function notifyAdminsRequestPending(
  requestId: number,
  type: RequestKind,
  title: string,
  year: number | null,
  posterUrl: string | null,
): Promise<void> {
  const label = requestTitleLabel(title, year);
  await notifyAdmins({
    build: (locale) => ({
      title: notificationCopy(locale, "requestPendingTitle", {
        kind: requestKindLabel(locale, type),
      }),
      body: notificationCopy(locale, "requestPendingBody", { title: label }),
    }),
    type: "request_pending",
    url: APP_PATHS.activityRequests,
    metadata: { requestId, subject: title },
    imageUrl: posterUrl,
    preferenceKey: "request_pending",
    logTag: "notifyAdminsRequestPending",
  });
}

/**
 * Flip an Approved movie or show request to Available and tell the requester.
 * Safe to call after anything that can complete the title: only an Approved
 * request flips, and only once.
 *
 * - Movie: its status is downloaded.
 * - Show: every episode that has already aired is downloaded (see
 *   allAiredEpisodesDownloaded), whatever the show's TMDB airing state and
 *   whatever the show-level status says. A single finished episode, or a
 *   season pack with other aired seasons missing, therefore does not flip it.
 */
export async function notifyRequestAvailable(
  libraryMediaId: number,
): Promise<void> {
  const req = await db.orm.public.MediaRequest.where({
    libraryMediaId,
    status: "approved",
  }).first();
  if (!req) return;

  const media = await db.orm.public.LibraryMedia.whereUnique({
    id: libraryMediaId,
  })
    .select("status", "type")
    .first();
  if (!media) return;
  const complete =
    media.type === "show"
      ? await allAiredEpisodesDownloaded(libraryMediaId)
      : media.status === "downloaded";
  if (!complete) return;

  await finalizeRequestAvailable(req, {
    libraryMediaId: req.libraryMediaId,
    urlLibraryMediaId: req.libraryMediaId,
  });
}

/**
 * Never-throwing wrapper for callers that mark episodes downloaded outside the
 * download-completion path (post-processing, rescan, TMDB refresh).
 */
export async function recheckRequestAvailable(
  libraryMediaId: number,
): Promise<void> {
  try {
    await notifyRequestAvailable(libraryMediaId);
  } catch (e) {
    console.warn(
      `[mediaRequests] availability re-check failed for media ${libraryMediaId}:`,
      e,
    );
  }
}

/**
 * Book counterpart of notifyRequestAvailable: movies/shows carry a single
 * libraryMediaId whose LibraryMedia.status flips to "downloaded", but a book
 * request is linked by libraryBookId and completion lives on its
 * BookEdition rows instead (see postProcessorBook.ts, the only writer of
 * status: "downloaded" for editions). "Available" fires the first time any
 * edition of the approved book lands — a request captures no ebook/audiobook
 * preference, so either format satisfies it.
 */
export async function notifyBookRequestAvailable(
  libraryBookId: number,
): Promise<void> {
  // Best-effort: this runs inline in post-processing (postProcessorBook.ts),
  // which must complete and leave the edition marked downloaded regardless
  // of whether the request-notify side effect succeeds.
  try {
    const req = await db.orm.public.MediaRequest.where({
      libraryBookId,
      status: "approved",
    }).first();
    if (!req) return;

    const downloadedEdition = await db.orm.public.BookEdition.where({
      bookId: libraryBookId,
      status: "downloaded",
    })
      .select("id")
      .first();
    if (!downloadedEdition) return;

    await finalizeRequestAvailable(req, {
      libraryMediaId: null,
      urlLibraryMediaId: null,
    });
  } catch (e) {
    console.warn(
      `[mediaRequests] notifyBookRequestAvailable failed for book ${libraryBookId}:`,
      e,
    );
  }
}

/** Shared status flip + notification for both the movie/show and book paths. */
async function finalizeRequestAvailable(
  req: {
    id: number;
    requestedById: string;
    title: string;
    year: number | null;
    posterUrl: string | null;
  },
  opts: { libraryMediaId: number | null; urlLibraryMediaId: number | null },
): Promise<void> {
  // Claim the flip first so concurrent re-checks notify only once.
  const claimed = await db.orm.public.MediaRequest.where({
    id: req.id,
    status: "approved",
  }).updateAndCount({ status: "available" });
  if (claimed === 0) return;

  const requester = await getNotificationTarget(req.requestedById);
  const locale = requester?.locale ?? null;
  const label = requestTitleLabel(req.title, req.year);
  const url =
    opts.urlLibraryMediaId != null
      ? buildLibraryNotificationUrl(opts.urlLibraryMediaId)
      : APP_PATHS.activityRequests;

  await createAndQueueNotification(
    req.requestedById,
    notificationCopy(locale, "requestAvailableTitle"),
    notificationCopy(locale, "requestAvailableBody", { title: label }),
    "request_available",
    url,
    { requestId: req.id, libraryMediaId: opts.libraryMediaId },
    req.posterUrl ?? undefined,
    { preferenceKey: "request_available" },
  );
}

/** The "your request was approved" notification to the requester. */
export async function notifyRequestApproved(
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
