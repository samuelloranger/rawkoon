import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { setManualBookStatus } from "@rawkoon/api/services/library/libraryStatus";
import type { BookEditionKind, BookEditionStatus } from "@rawkoon/shared/types";

export const EDITION_STATUSES = [
  "wanted",
  "downloading",
  "downloaded",
  "skipped",
  "upgrading",
];

const editionColumns = [
  "bookEditions.id",
  "bookEditions.kind",
  "bookEditions.status",
  "bookEditions.monitored",
  "bookEditions.bookQualityProfileId",
  "bookEditions.narrators",
  "bookEditions.durationSecs",
  "bookEditions.searchAttempts",
  "bookEditions.lastGrabbedAt",
  "bookEditions.totalSizeBytes",
  "bookEditions.offlineReady",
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
          .selectFrom("bookQualityProfiles")
          .select(["id", "name"])
          .where("id", "=", row.bookQualityProfileId)
          .executeTakeFirst()) ?? null);
  const files = await db
    .selectFrom("bookFiles")
    .select(["id", "format"])
    .where("editionId", "=", row.id)
    .execute();
  return { ...row, bookQualityProfile, files };
};

export const findEditionIdByKind = async (
  bookId: number,
  kind: BookEditionKind,
) =>
  (await db
    .selectFrom("bookEditions")
    .select("id")
    .where("bookId", "=", bookId)
    .where("kind", "=", kind)
    .executeTakeFirst()) ?? null;

export const updateEdition = async (
  id: number,
  data: {
    monitored?: boolean;
    status?: BookEditionStatus;
    bookQualityProfileId?: number | null;
  },
) => {
  let row =
    data.status !== undefined
      ? await setManualBookStatus(id, data.status)
      : undefined;
  const fields = {
    ...(data.monitored !== undefined ? { monitored: data.monitored } : {}),
    ...(data.bookQualityProfileId !== undefined
      ? { bookQualityProfileId: data.bookQualityProfileId }
      : {}),
  };
  if (Object.keys(fields).length > 0) {
    row = await touch(db, "bookEditions")
      .set(fields)
      .where("id", "=", id)
      .returningAll()
      .executeTakeFirstOrThrow();
  }
  // An empty update leaves updated_at alone but still throws on a missing row.
  if (!row) {
    row = await db
      .selectFrom("bookEditions")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  }
  return withRelations(row);
};

export const bookExists = async (id: number): Promise<boolean> =>
  (await db
    .selectFrom("libraryBooks")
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
        .selectFrom("bookQualityProfiles")
        .select("id")
        .where((eb) => eb.or([eb("kind", "=", kind), eb("kind", "=", "both")]))
        .orderBy("kind", "asc")
        .limit(1)
        .executeTakeFirst()
    )?.id ??
    null;

  const created = await db
    .insertInto("bookEditions")
    .values({
      bookId,
      kind,
      monitored: opts.monitored ?? true,
      bookQualityProfileId: profile,
      updatedAt: new Date(),
    })
    .returning(editionColumns)
    .executeTakeFirstOrThrow();
  return withRelations(created);
}

export const findEditionWithFiles = async (
  bookId: number,
  kind: BookEditionKind,
) => {
  const edition = await db
    .selectFrom("bookEditions")
    .selectAll()
    .where("bookId", "=", bookId)
    .where("kind", "=", kind)
    .executeTakeFirst();
  if (!edition) return null;
  const files = await db
    .selectFrom("bookFiles")
    .selectAll()
    .where("editionId", "=", edition.id)
    .orderBy("fileName", "asc")
    .execute();
  return { ...edition, files };
};

export async function deleteEditionFile(
  bookId: number,
  fileId: number,
): Promise<boolean> {
  const file = await db
    .selectFrom("bookFiles")
    .innerJoin("bookEditions", "bookEditions.id", "bookFiles.editionId")
    .select("bookFiles.id")
    .where("bookFiles.id", "=", fileId)
    .where("bookEditions.bookId", "=", bookId)
    .executeTakeFirst();
  if (!file) return false;
  await db
    .deleteFrom("bookFiles")
    .where("id", "=", file.id)
    .returning("id")
    .executeTakeFirstOrThrow();
  return true;
}
