import { db } from "@rawkoon/api/db/kysely";
import { APP_PATHS } from "@rawkoon/shared/constants";
import { buildNotificationUrl } from "@rawkoon/shared/utils";
import { downloadLifecycleKey } from "@rawkoon/api/services/notification/notificationLifecycle";
import {
  notificationCopy,
  truncateReleaseTitle,
} from "@rawkoon/api/services/notification/notificationCopy";
import { notifyAdmins } from "@rawkoon/api/services/notification/notifyAdmins";

const KIND_LABEL: Record<string, "bookKindEbook" | "bookKindAudiobook"> = {
  ebook: "bookKindEbook",
  audiobook: "bookKindAudiobook",
};

const lifecycleKeyFor = (downloadHistoryId: number | null) =>
  downloadHistoryId != null
    ? downloadLifecycleKey(downloadHistoryId)
    : undefined;

async function editionContext(editionId: number): Promise<{
  bookId: number;
  title: string;
  label: string;
  kindKey: "bookKindEbook" | "bookKindAudiobook";
  coverUrl: string | null;
} | null> {
  const edition = await db
    .selectFrom("book_editions")
    .innerJoin("library_books", "library_books.id", "book_editions.book_id")
    .select([
      "book_editions.kind",
      "library_books.id as bookId",
      "library_books.title",
      "library_books.published_year as publishedYear",
      "library_books.authors",
      "library_books.cover_url as coverUrl",
    ])
    .where("book_editions.id", "=", editionId)
    .executeTakeFirst();
  if (!edition) return null;

  const author = edition.authors[0];
  const year = edition.publishedYear ? ` (${edition.publishedYear})` : "";
  const kindKey = KIND_LABEL[edition.kind] ?? "bookKindEbook";
  return {
    bookId: edition.bookId,
    title: edition.title,
    label: author
      ? `${edition.title}${year} by ${author}`
      : `${edition.title}${year}`,
    kindKey,
    coverUrl: edition.coverUrl,
  };
}

export async function notifyAdminsBookGrabbed(
  editionId: number,
  releaseTitle: string,
  isUpgrade = false,
  downloadHistoryId: number | null = null,
): Promise<void> {
  const ctx = await editionContext(editionId);
  if (!ctx) return;
  const release = truncateReleaseTitle(releaseTitle);
  await notifyAdmins({
    build: (locale) => ({
      title: notificationCopy(
        locale,
        isUpgrade ? "bookUpgradeGrabbedTitle" : "bookGrabbedTitle",
        { kind: notificationCopy(locale, ctx.kindKey) },
      ),
      body: notificationCopy(locale, "bookEventBody", {
        body: `${ctx.label} — ${release}`,
      }),
      type: "book_grabbed",
      url: `/books/${ctx.bookId}`,
    }),
    imageUrl: ctx.coverUrl,
    metadata: {
      book_id: ctx.bookId,
      is_upgrade: isUpgrade,
      subject: ctx.title,
      detail: release,
      release,
    },
    preferenceKey: "book_grabbed",
    // A grab shows in the app; only the download it leads to reaches devices.
    push: false,
    lifecycleKey: lifecycleKeyFor(downloadHistoryId),
    logTag: "notifyAdminsBookGrabbed",
  });
}

export async function notifyAdminsBookDownloaded(
  editionId: number,
  isUpgrade = false,
  downloadHistoryId: number | null = null,
  /** A grab whose file another grab already placed: settle its row without a push. */
  quiet = false,
): Promise<void> {
  const ctx = await editionContext(editionId);
  if (!ctx) return;
  await notifyAdmins({
    build: (locale) => ({
      title: notificationCopy(
        locale,
        isUpgrade ? "bookUpgradedTitle" : "bookDownloadedTitle",
        { kind: notificationCopy(locale, ctx.kindKey) },
      ),
      body: isUpgrade
        ? notificationCopy(locale, "bookUpgradedBody", { label: ctx.label })
        : notificationCopy(locale, "bookEventBody", {
            body: `${ctx.label} is now in your library.`,
          }),
      type: "book_downloaded",
      url: `/books/${ctx.bookId}`,
    }),
    imageUrl: ctx.coverUrl,
    metadata: {
      book_id: ctx.bookId,
      is_upgrade: isUpgrade,
      subject: ctx.title,
    },
    preferenceKey: "book_downloaded",
    lifecycleKey: lifecycleKeyFor(downloadHistoryId),
    ...(quiet ? { push: false, updateOnly: true } : {}),
    logTag: "notifyAdminsBookDownloaded",
  });
}

export async function notifyAdminsBookImportFailed(
  editionId: number,
  reason: string,
  isUpgrade = false,
  downloadHistoryId: number | null = null,
): Promise<void> {
  const ctx = await editionContext(editionId);
  if (!ctx) return;
  await notifyAdmins({
    build: (locale) => ({
      title: notificationCopy(
        locale,
        isUpgrade ? "bookUpgradeFailedTitle" : "bookImportFailedTitle",
        { kind: notificationCopy(locale, ctx.kindKey) },
      ),
      // A failed upgrade still leaves a copy in the library, unlike a failed first grab.
      body: isUpgrade
        ? notificationCopy(locale, "bookUpgradeFailedBody", {
            label: ctx.label,
            reason,
          })
        : notificationCopy(locale, "bookEventBody", {
            body: `${ctx.label}: ${reason}`,
          }),
      type: "book_import_failed",
      url: `/books/${ctx.bookId}`,
    }),
    imageUrl: ctx.coverUrl,
    metadata: {
      book_id: ctx.bookId,
      is_upgrade: isUpgrade,
      subject: ctx.title,
      detail: reason,
    },
    preferenceKey: "book_failed",
    lifecycleKey: lifecycleKeyFor(downloadHistoryId),
    logTag: "notifyAdminsBookImportFailed",
  });
}

export async function notifyAdminsBookSearchSkipped(
  editionId: number,
  reason: string,
): Promise<void> {
  const ctx = await editionContext(editionId);
  if (!ctx) return;
  await notifyAdmins({
    build: (locale) => ({
      title: notificationCopy(locale, "bookSearchSkippedTitle", {
        kind: notificationCopy(locale, ctx.kindKey),
      }),
      body: notificationCopy(locale, "bookEventBody", {
        body: `${ctx.label}: ${reason}`,
      }),
      type: "book_search_skipped",
      url: `/books/${ctx.bookId}`,
    }),
    imageUrl: ctx.coverUrl,
    metadata: { book_id: ctx.bookId },
    preferenceKey: "book_search_skipped",
    logTag: "notifyAdminsBookSearchSkipped",
  });
}

export async function notifyAdminsAuthorNewReleases(
  authorName: string,
  titles: string[],
): Promise<void> {
  if (titles.length === 0) return;
  const shown = titles.slice(0, 5).join(", ");
  const more = titles.length > 5 ? ` and ${titles.length - 5} more` : "";
  const url = buildNotificationUrl(APP_PATHS.books, { search: authorName });
  await notifyAdmins({
    build: (locale) => ({
      title: notificationCopy(locale, "authorNewReleasesTitle", {
        author: authorName,
      }),
      body: notificationCopy(locale, "authorNewReleasesBody", {
        count: titles.length,
        titles: shown,
        more,
      }),
      type: "author_new_release",
      url,
    }),
    preferenceKey: "book_author_releases",
    logTag: "notifyAdminsAuthorNewReleases",
  });
}
