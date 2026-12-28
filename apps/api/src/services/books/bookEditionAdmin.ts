import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";
import { touch } from "@rawkoon/api/db/touch";
import type { BookEditionKind } from "@rawkoon/shared/types";

export const EDITION_STATUSES = [
  "wanted",
  "downloading",
  "downloaded",
  "skipped",
  "upgrading",
];

const editionColumns = [
  "book_editions.id",
  "book_editions.kind",
  "book_editions.status",
  "book_editions.monitored",
  "book_editions.book_quality_profile_id as bookQualityProfileId",
  "book_editions.narrators",
  "book_editions.duration_secs as durationSecs",
  "book_editions.search_attempts as searchAttempts",
  "book_editions.last_grabbed_at as lastGrabbedAt",
  "book_editions.total_size_bytes as totalSizeBytes",
  "book_editions.offline_ready as offlineReady",
] as const;

/** The edition with its profile (name only) and its files (id and format), as the mapper reads them. */
const withRelations = async <
  R extends { id: number; bookQualityProfileId: number | null },
>(
  row: R,
) => {
  const bookQualityProfile =
    row.bookQualityProfileId === null
      ? null
      : ((await db
          .selectFrom("book_quality_profiles")
          .select(["id", "name"])
          .where("id", "=", row.bookQualityProfileId)
          .executeTakeFirst()) ?? null);
  const files = await db
    .selectFrom("book_files")
    .select(["id", "format"])
    .where("edition_id", "=", row.id)
    .execute();
  return { ...row, bookQualityProfile, files };
};

export const findEditionIdByKind = async (
  bookId: number,
  kind: BookEditionKind,
) =>
  (await db
    .selectFrom("book_editions")
    .select("id")
    .where("book_id", "=", bookId)
    .where("kind", "=", kind)
    .executeTakeFirst()) ?? null;

export const findBookQualityProfile = async (id: number) =>
  (await db
    .selectFrom("book_quality_profiles")
    .select(["id", "kind"])
    .where("id", "=", id)
    .executeTakeFirst()) ?? null;

export const updateEdition = async (
  id: number,
  data: {
    monitored?: boolean;
    status?: string;
    bookQualityProfileId?: number | null;
  },
) => {
  const fields = {
    ...(data.monitored !== undefined ? { monitored: data.monitored } : {}),
    ...(data.status !== undefined ? { status: data.status } : {}),
    ...(data.bookQualityProfileId !== undefined
      ? { book_quality_profile_id: data.bookQualityProfileId }
      : {}),
  };
  // An empty update left updated_at alone in Prisma but still threw on a missing row.
  const row =
    Object.keys(fields).length === 0
      ? await db
          .selectFrom("book_editions")
          .select(editionColumns)
          .where("id", "=", id)
          .executeTakeFirstOrThrow()
      : await touch(db, "book_editions")
          .set(fields)
          .where("id", "=", id)
          .returning(editionColumns)
          .executeTakeFirstOrThrow();
  return withRelations(camelRow(row));
};

export const bookExists = async (id: number): Promise<boolean> =>
  (await db
    .selectFrom("library_books")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst()) !== undefined;

export async function createEdition(
  bookId: number,
  kind: BookEditionKind,
  opts: { monitored?: boolean; bookQualityProfileId?: number | null },
) {
  const profile =
    opts.bookQualityProfileId ??
    (
      await db
        .selectFrom("book_quality_profiles")
        .select("id")
        .where((eb) => eb.or([eb("kind", "=", kind), eb("kind", "=", "both")]))
        .orderBy("kind", "asc")
        .limit(1)
        .executeTakeFirst()
    )?.id ??
    null;

  const created = await db
    .insertInto("book_editions")
    .values({
      book_id: bookId,
      kind,
      monitored: opts.monitored ?? true,
      book_quality_profile_id: profile,
      updated_at: new Date(),
    })
    .returning(editionColumns)
    .executeTakeFirstOrThrow();
  return withRelations(camelRow(created));
}

export const findEditionWithFiles = async (
  bookId: number,
  kind: BookEditionKind,
) => {
  const edition = await db
    .selectFrom("book_editions")
    .selectAll()
    .where("book_id", "=", bookId)
    .where("kind", "=", kind)
    .executeTakeFirst();
  if (!edition) return null;
  const files = await db
    .selectFrom("book_files")
    .selectAll()
    .where("edition_id", "=", edition.id)
    .orderBy("file_name", "asc")
    .execute();
  return { ...camelRow(edition), files: files.map(camelRow) };
};

export async function deleteEditionFile(
  bookId: number,
  fileId: number,
): Promise<boolean> {
  const file = await db
    .selectFrom("book_files")
    .innerJoin("book_editions", "book_editions.id", "book_files.edition_id")
    .select("book_files.id")
    .where("book_files.id", "=", fileId)
    .where("book_editions.book_id", "=", bookId)
    .executeTakeFirst();
  if (!file) return false;
  await db
    .deleteFrom("book_files")
    .where("id", "=", file.id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return true;
}
