import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
import {
  AUTO_SYNC_DEVICE_ID,
  scheduleProgressSync,
} from "@rawkoon/api/services/books/progressAutoSync";
import { applyListeningCredit } from "@rawkoon/api/services/books/listeningStats";

const progressBookSelect = {
  edition: {
    select: {
      book: {
        select: { id: true, title: true, authors: true, coverUrl: true },
      },
    },
  },
} as const;

/**
 * A client timestamp is trusted backwards but not forwards.
 *
 * Last-write-wins uses the client `updated_at`, so a device clock set years in
 * the future would otherwise win every sync forever.
 */
export const clampClientTimestamp = (clientIso: string, now: Date): Date => {
  const parsed = new Date(clientIso);
  if (Number.isNaN(parsed.getTime())) return now;
  return parsed.getTime() > now.getTime() ? now : parsed;
};

export const findManifestEdition = async (id: number) => {
  const edition = await db.orm.public.BookEdition.whereUnique({ id })
    .select("id", "offlineReady")
    .include("book", (b) => b.select("id", "title", "authors"))
    .include("chapters", (c) =>
      c
        .select("index", "title", "startSecs", "endSecs")
        .orderBy((ch) => ch.index.asc())
        .include("bookFile", (f) =>
          f.select("id", "sizeBytes", "sha256", "filePath"),
        ),
    )
    .first();
  if (!edition) return null;
  return {
    ...edition,
    book: requireRow(edition.book),
    chapters: edition.chapters.map((c) => ({
      ...c,
      bookFile: requireRow(c.bookFile),
    })),
  };
};

export const findBookFilePath = (id: number) =>
  db.orm.public.BookFile.whereUnique({ id }).select("filePath").first();

// The edition's book as the progress lists return it: { book: {...} }, no edition id.
const progressEdition = (
  edition: {
    book: {
      id: number;
      title: string;
      authors: readonly string[];
      coverUrl: string | null;
    } | null;
  } | null,
) => ({ book: requireRow(requireRow(edition).book) });

export const listListeningProgress = async (userId: string) =>
  (
    await db.orm.public.BookListeningProgress.where({ userId })
      .select(
        "editionId",
        "positionSecs",
        "totalDurationSecs",
        "finished",
        "updatedAt",
      )
      .include("edition", (e) =>
        e
          .select("id")
          .include("book", (b) =>
            b.select("id", "title", "authors", "coverUrl"),
          ),
      )
      .orderBy((p) => p.updatedAt.desc())
      .all()
  ).map(({ edition, ...row }) => ({
    ...row,
    edition: progressEdition(edition),
  }));

export const listReadingProgress = async (userId: string) =>
  (
    await db.orm.public.BookReadingProgress.where({ userId })
      .select(
        "editionId",
        "fileId",
        "spineIndex",
        "spinePath",
        "spineCount",
        "scrollFraction",
        "locator",
        "finished",
        "updatedAt",
      )
      .include("edition", (e) =>
        e
          .select("id")
          .include("book", (b) =>
            b.select("id", "title", "authors", "coverUrl"),
          ),
      )
      .orderBy((p) => p.updatedAt.desc())
      .all()
  ).map(({ edition, ...row }) => ({
    ...row,
    edition: progressEdition(edition),
  }));

const findEditionForProgress = (id: number) =>
  db.orm.public.BookEdition.whereUnique({ id }).select("id", "bookId").first();

type ListeningBody = {
  position_secs: number;
  total_duration_secs: number;
  finished?: boolean;
  updated_at: string;
  device_id?: string;
};

export type SaveListeningResult = "edition_not_found" | "stale" | "applied";

export async function saveListeningProgress(
  userId: string,
  editionId: number,
  body: ListeningBody,
): Promise<SaveListeningResult> {
  const edition = await findEditionForProgress(editionId);
  if (!edition) return "edition_not_found";

  const now = new Date();
  const updatedAt = clampClientTimestamp(body.updated_at, now);

  const existing = await db.orm.public.BookListeningProgress.where({
    userId,
    editionId,
  })
    .select("updatedAt", "positionSecs", "receivedAt")
    .first();
  if (existing && existing.updatedAt > updatedAt) return "stale";

  const baseData = {
    positionSecs: body.position_secs,
    totalDurationSecs: body.total_duration_secs,
    updatedAt,
    receivedAt: now,
    deviceId: body.device_id ?? null,
  };

  const updateData = {
    ...baseData,
    ...(body.finished === undefined ? {} : { finished: body.finished }),
  };

  await db.orm.public.BookListeningProgress.upsert({
    conflictOn: ["userId", "editionId"],
    update: updateData,
    create: {
      ...baseData,
      finished: body.finished ?? false,
      userId,
      editionId,
    },
  });

  await applyListeningCredit({
    userId,
    created: !existing,
    previous: existing,
    newPosition: body.position_secs,
    receivedAt: now,
  });

  if (body.device_id !== AUTO_SYNC_DEVICE_ID)
    void scheduleProgressSync({
      userId,
      bookId: edition.bookId,
      direction: "listen_to_read",
    });

  return "applied";
}

type ReadingBody = {
  file_id?: number | null;
  spine_index: number;
  spine_path: string;
  spine_count: number;
  scroll_fraction: number;
  locator?: string | null;
  finished?: boolean;
  updated_at: string;
  device_id?: string;
};

export type SaveReadingResult =
  "edition_not_found" | "spine_out_of_range" | "stale" | "applied";

export async function saveReadingProgress(
  userId: string,
  editionId: number,
  body: ReadingBody,
): Promise<SaveReadingResult> {
  const edition = await findEditionForProgress(editionId);
  if (!edition) return "edition_not_found";

  if (body.spine_index < 0 || body.spine_index >= body.spine_count) {
    return "spine_out_of_range";
  }

  const now = new Date();
  const updatedAt = clampClientTimestamp(body.updated_at, now);

  const existing = await db.orm.public.BookReadingProgress.where({
    userId,
    editionId,
  })
    .select("updatedAt")
    .first();
  if (existing && existing.updatedAt > updatedAt) return "stale";

  const baseData = {
    fileId: body.file_id ?? null,
    spineIndex: body.spine_index,
    spinePath: body.spine_path,
    spineCount: body.spine_count,
    // Clamped rather than rejected: a client that reports 1.0000001 after a
    // bounce-scroll should not lose its position over it.
    scrollFraction: Math.min(Math.max(body.scroll_fraction, 0), 1),
    locator: body.locator ?? null,
    updatedAt,
    receivedAt: now,
    deviceId: body.device_id ?? null,
  };

  await db.orm.public.BookReadingProgress.upsert({
    conflictOn: ["userId", "editionId"],
    update: {
      ...baseData,
      ...(body.finished === undefined ? {} : { finished: body.finished }),
    },
    create: {
      ...baseData,
      finished: body.finished ?? false,
      userId,
      editionId,
    },
  });

  if (body.device_id !== AUTO_SYNC_DEVICE_ID)
    void scheduleProgressSync({
      userId,
      bookId: edition.bookId,
      direction: "read_to_listen",
    });

  return "applied";
}
