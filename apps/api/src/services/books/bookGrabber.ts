import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { getActiveIndexerManager } from "@rawkoon/api/services/indexerManager";
import type { GrabResult } from "@rawkoon/api/services/mediaGrabber/mediaGrabberConflicts";
import { grabTarget } from "@rawkoon/api/services/grab/grabPipeline";
import { logActivity } from "@rawkoon/api/utils/activityLogs";
import { emitBookUpdate } from "@rawkoon/api/services/libraryEvents";
import type { BookEditionKind, BookRelease } from "@rawkoon/shared/types";
import {
  scoreBookRelease,
  type BookScoreProfile,
} from "@rawkoon/api/utils/books/bookReleaseScorer";
import { notifyAdminsBookGrabbed } from "@rawkoon/api/workers/notifyBookEvents";
import { qbCategoryForEditionKind } from "./bookCategories";
import { pickBookCandidate, type BookPickCandidate } from "./bookAiPick";
import {
  AI_DECLINED_REASON,
  INDEXER_UNREACHABLE_REASON,
} from "@rawkoon/api/constants/libraryGrab";
import type { AiTrigger } from "@rawkoon/shared/types";
import { tryAdoptDuplicateForBook } from "./bookAdopt";

export { qbCategoryForEditionKind };

/** Torznab book-search only supports `q`, so every search is freetext and correctness rests on the query ladder and the reject filter. */

const DEFAULT_PROFILE: Record<BookEditionKind, BookScoreProfile> = {
  ebook: {
    allowedFormats: ["epub", "azw3", "mobi", "pdf"],
    cutoffFormat: "epub",
    preferRetail: true,
    maxSizeMb: null,
    minSeeders: 1,
    minAudioBitrate: null,
    preferredLanguages: [],
    prioritizedTrackers: [],
    preferTrackerOverQuality: false,
  },
  audiobook: {
    allowedFormats: ["m4b", "mp3", "flac", "ogg"],
    cutoffFormat: "m4b",
    preferRetail: true,
    maxSizeMb: null,
    minSeeders: 1,
    minAudioBitrate: null,
    preferredLanguages: [],
    prioritizedTrackers: [],
    preferTrackerOverQuality: false,
  },
};

export type EditionContext = {
  editionId: number;
  kind: BookEditionKind;
  bookTitle: string;
  authors: string[];
  bookLanguage: string;
  seriesName: string | null;
  seriesPosition: number | null;
  profile: BookScoreProfile;
};

/** Exported so the RSS pass resolves the same scoring profile, including the book's own language as a preference. */
export async function loadEditionContext(
  editionId: number,
): Promise<EditionContext | null> {
  const edition = await db
    .selectFrom("bookEditions")
    .select(["id", "kind", "bookId", "bookQualityProfileId"])
    .where("id", "=", editionId)
    .executeTakeFirst();
  if (!edition) return null;
  const book = await db
    .selectFrom("libraryBooks")
    .select([
      "title",
      "authors",
      "language",
      "overrides",
      "seriesName",
      "seriesPosition",
    ])
    .where("id", "=", edition.bookId)
    .executeTakeFirstOrThrow();
  const profileRow =
    edition.bookQualityProfileId == null
      ? undefined
      : await db
          .selectFrom("bookQualityProfiles")
          .selectAll()
          .where("id", "=", edition.bookQualityProfileId)
          .executeTakeFirst();
  const p = profileRow ? profileRow : undefined;

  const kind = edition.kind as BookEditionKind;
  const profile: BookScoreProfile = p
    ? {
        allowedFormats: p.allowedFormats,
        cutoffFormat: p.cutoffFormat,
        preferRetail: p.preferRetail,
        maxSizeMb: p.maxSizeMb,
        minSeeders: p.minSeeders,
        minAudioBitrate: p.minAudioBitrate,
        preferredLanguages: p.preferredLanguages,
        prioritizedTrackers: p.prioritizedTrackers,
        preferTrackerOverQuality: p.preferTrackerOverQuality,
      }
    : DEFAULT_PROFILE[kind];

  // The book's own language is always a preference, even when the profile lists none.
  const preferredLanguages = profile.preferredLanguages.includes(book.language)
    ? profile.preferredLanguages
    : [...profile.preferredLanguages, book.language];

  return {
    editionId,
    kind,
    bookTitle: book.title,
    authors: book.authors,
    bookLanguage: book.language,
    seriesName: book.seriesName ?? null,
    seriesPosition: book.seriesPosition ?? null,
    profile: { ...profile, preferredLanguages },
  };
}

/** Surname first (most discriminating token trackers carry); bare title covers releases that omit the author. */
export function buildBookQueries(ctx: {
  bookTitle: string;
  authors: string[];
  kind: BookEditionKind;
  profile: BookScoreProfile;
}): string[] {
  const queries: string[] = [];
  const seen = new Set<string>();
  const push = (q: string) => {
    const t = q.trim().replace(/\s+/g, " ");
    if (!t) return;
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    queries.push(t);
  };

  const surname = ctx.authors[0]?.trim().split(/\s+/).pop();
  if (surname) push(`${ctx.bookTitle} ${surname}`);
  push(ctx.bookTitle);
  const preferredFormat = ctx.profile.allowedFormats[0];
  if (preferredFormat) push(`${ctx.bookTitle} ${preferredFormat}`);

  return queries;
}

export interface BookSearchOutcome {
  releases: BookRelease[];
  indexerWarnings: { id: string; name: string; error: string }[];
  /** Null when an indexer is configured but returned nothing usable. */
  error?: string;
  /** Every query failed to reach the indexer. */
  unreachable?: boolean;
}

/** Stops at the first query that yields a viable release. */
export async function searchBookReleases(
  editionId: number,
): Promise<BookSearchOutcome> {
  const ctx = await loadEditionContext(editionId);
  if (!ctx)
    return { releases: [], indexerWarnings: [], error: "Edition not found" };

  const adapter = await getActiveIndexerManager();
  if (!adapter) {
    return {
      releases: [],
      indexerWarnings: [],
      error: "No indexer manager configured",
    };
  }

  const queries = buildBookQueries(ctx);
  const byGuid = new Map<string, BookRelease>();
  const warnings = new Map<
    string,
    { id: string; name: string; error: string }
  >();

  let answered = false;
  for (const query of queries) {
    const { releases, indexerWarnings, unreachable } = await adapter.search({
      query,
      type: "freetext",
      // Kind comes from the parsed format because trackers file audiobooks under Books too.
      mediaType: ctx.kind === "audiobook" ? "audiobook" : "book",
      limit: 100,
    });

    for (const w of indexerWarnings) warnings.set(w.id, w);
    if (!unreachable) answered = true;

    for (const r of releases) {
      if (byGuid.has(r.guid)) continue;
      const scored = scoreBookRelease(
        {
          title: r.title,
          sizeBytes: r.sizeBytes,
          seeders: r.seeders,
          indexer: r.indexer,
        },
        {
          bookTitle: ctx.bookTitle,
          authors: ctx.authors,
          kind: ctx.kind,
          profile: ctx.profile,
        },
      );

      byGuid.set(r.guid, {
        guid: r.guid,
        title: r.title,
        indexer: r.indexer,
        size_bytes: r.sizeBytes,
        seeders: r.seeders,
        leechers: r.leechers,
        age: r.age,
        download_url: r.downloadUrl,
        magnet_url: r.magnetUrl,
        format: scored.parsed.format,
        kind: scored.kind,
        audio_bitrate: scored.parsed.audioBitrate,
        language: scored.parsed.language,
        release_group: scored.parsed.releaseGroup,
        is_retail: scored.parsed.isRetail,
        score: scored.score,
        rejected: scored.rejected,
        rejections: scored.rejections,
      });
    }

    if ([...byGuid.values()].some((r) => !r.rejected)) break;
  }

  const releases = [...byGuid.values()].sort((a, b) => {
    if (a.rejected !== b.rejected) return a.rejected ? 1 : -1;
    return b.score - a.score;
  });

  return {
    releases,
    indexerWarnings: [...warnings.values()],
    ...(!answered && queries.length > 0
      ? { error: INDEXER_UNREACHABLE_REASON, unreachable: true }
      : {}),
  };
}

/** Same shape as a media grab's result; only the grab pipeline and an indexer outage set a refusal. */
export type BookGrabOutcome = GrabResult;

/** The partial unique index enforces one active grab per edition; the pre-check gives a clean message and the pipeline's unique violation catch closes the race. */
export async function grabBookRelease(opts: {
  editionId: number;
  downloadUrl: string;
  releaseTitle: string;
  indexer?: string | null;
  isUpgrade?: boolean;
  aiPicked?: boolean;
  sizeBytes?: number | null;
}): Promise<BookGrabOutcome> {
  const releaseTitle = opts.releaseTitle.trim();
  const ctx = await loadEditionContext(opts.editionId);
  if (!ctx) return { grabbed: false, reason: "Edition not found" };

  return grabTarget(
    {
      logPrefix: "[bookGrabber]",
      category: qbCategoryForEditionKind(ctx.kind),
      spaceKind: ctx.kind,
      findConflict: async () => {
        const activeGrab = await db
          .selectFrom("downloadHistory")
          .select("id")
          .where("bookEditionId", "=", opts.editionId)
          .where("completedAt", "is", null)
          .where("failed", "=", false)
          .orderBy("id", "desc")
          .limit(1)
          .executeTakeFirst();
        return activeGrab
          ? {
              grabbed: false,
              reason: `Already downloading (grab #${activeGrab.id})`,
            }
          : null;
      },
      historyData: () => ({ bookEditionId: opts.editionId }),
      raceRefusal: { grabbed: false, reason: "Already downloading" },
      // The client already holding this torrent is common after an earlier attempt outlived its history row.
      adopt: async ({ client, dhRowId, torrentHash }) =>
        !!(await tryAdoptDuplicateForBook({
          adapter: client,
          dhRowId,
          editionId: opts.editionId,
          kind: ctx.kind,
          torrentHash,
          releaseTitle,
          bookTitle: ctx.bookTitle,
          isUpgrade: opts.isUpgrade,
        })),
      markGrabbed: async () => {
        const updated = await touch(db, "bookEditions")
          .set({
            // An upgrade keeps its old file; revertToWantedIfNoActiveGrabs relies on this to restore downloaded, not wanted.
            status: opts.isUpgrade ? "upgrading" : "downloading",
            // Kept (media resets to 0): nothing resets it on revert-to-wanted, so this caps a grab-then-fail loop at MAX_CRON_GRAB_ATTEMPTS.
            searchAttempts: (eb) => eb("searchAttempts", "+", 1),
          })
          .where("id", "=", opts.editionId)
          .returning("bookId")
          .executeTakeFirstOrThrow();
        emitBookUpdate(updated.bookId);
      },
      announce: async (dhRowId) => {
        try {
          await notifyAdminsBookGrabbed(
            opts.editionId,
            releaseTitle,
            opts.isUpgrade ?? false,
            dhRowId,
          );
        } catch (e) {
          console.warn("[bookGrabber] grab notification failed:", e);
        }
        try {
          await logActivity({
            type: "book_grab",
            payload: {
              editionId: opts.editionId,
              kind: ctx.kind,
              bookTitle: ctx.bookTitle,
              releaseTitle,
            },
          });
        } catch {
          // Activity logging is best-effort; never fail a successful grab on it.
        }
      },
    },
    opts,
  );
}

export function describeBookRelease(r: BookRelease): BookPickCandidate {
  return {
    title: r.title,
    sizeBytes: r.size_bytes,
    seeders: r.seeders,
    score: r.score,
    format: r.format,
    kind: r.kind,
    language: r.language,
    audioBitrate: r.audio_bitrate,
    indexer: r.indexer,
  };
}

/** Search, then grab the best viable release. */
export async function searchAndGrabBook(
  editionId: number,
  trigger: AiTrigger = "scheduled",
): Promise<BookGrabOutcome> {
  const { releases, error, unreachable } = await searchBookReleases(editionId);
  if (error) {
    return {
      grabbed: false,
      reason: error,
      ...(unreachable ? { refusal: "indexer_unreachable" as const } : {}),
    };
  }

  const viable = releases.filter(
    (r) => !r.rejected && (r.download_url || r.magnet_url),
  );
  if (viable.length === 0) {
    return { grabbed: false, reason: "No matching releases found" };
  }
  // searchBookReleases already sorted viable-first by descending score.
  const edition = await loadEditionContext(editionId);
  const { pick: best, aiPicked } = edition
    ? await pickBookCandidate(edition, viable, trigger, describeBookRelease)
    : { pick: viable[0], aiPicked: false };
  if (!best) return { grabbed: false, reason: AI_DECLINED_REASON };

  const url = best.download_url ?? best.magnet_url;
  if (!url) return { grabbed: false, reason: "Release has no download URL" };

  return grabBookRelease({
    editionId,
    downloadUrl: url,
    releaseTitle: best.title,
    indexer: best.indexer,
    aiPicked,
    sizeBytes: best.size_bytes,
  });
}
