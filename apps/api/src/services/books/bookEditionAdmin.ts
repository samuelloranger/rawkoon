import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
import { or } from "@prisma/orm-postgres/orm-client";
import type { BookEditionKind } from "@rawkoon/shared/types";

export const EDITION_STATUSES = [
  "wanted",
  "downloading",
  "downloaded",
  "skipped",
  "upgrading",
];

// The scalar columns every edition response carries.
const editionColumns = [
  "id",
  "kind",
  "status",
  "monitored",
  "bookQualityProfileId",
  "narrators",
  "durationSecs",
  "searchAttempts",
  "lastGrabbedAt",
  "totalSizeBytes",
  "offlineReady",
] as const;

export const findEditionIdByKind = (bookId: number, kind: BookEditionKind) =>
  db.orm.public.BookEdition.where({ bookId, kind }).select("id").first();

export const findBookQualityProfile = (id: number) =>
  db.orm.public.BookQualityProfile.whereUnique({ id })
    .select("id", "kind")
    .first();

export const updateEdition = async (
  id: number,
  data: {
    monitored?: boolean;
    status?: string;
    bookQualityProfileId?: number | null;
  },
) =>
  requireRow(
    await db.orm.public.BookEdition.whereUnique({ id })
      .select(...editionColumns)
      .include("bookQualityProfile", (p) => p.select("id", "name"))
      .include("files", (f) => f.select("id", "format"))
      .updateFirst({
        // @updatedAt is set on every update in Prisma 7, even an empty one; Prisma 8 skips an empty update.
        updatedAt: new Date(),
        ...(data.monitored !== undefined ? { monitored: data.monitored } : {}),
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.bookQualityProfileId !== undefined
          ? { bookQualityProfileId: data.bookQualityProfileId }
          : {}),
      }),
  );

export const bookExists = async (id: number): Promise<boolean> =>
  !!(await db.orm.public.LibraryBook.whereUnique({ id }).select("id").first());

export async function createEdition(
  bookId: number,
  kind: BookEditionKind,
  opts: { monitored?: boolean; bookQualityProfileId?: number | null },
) {
  const profile =
    opts.bookQualityProfileId ??
    (
      await db.orm.public.BookQualityProfile.where((p) =>
        or(p.kind.eq(kind), p.kind.eq("both")),
      )
        .select("id")
        .orderBy((p) => p.kind.asc())
        .first()
    )?.id ??
    null;

  return db.orm.public.BookEdition.select(...editionColumns)
    .include("bookQualityProfile", (p) => p.select("id", "name"))
    .include("files", (f) => f.select("id", "format"))
    .create({
      bookId,
      kind,
      monitored: opts.monitored ?? true,
      bookQualityProfileId: profile,
    });
}

export const findEditionWithFiles = (bookId: number, kind: BookEditionKind) =>
  db.orm.public.BookEdition.where({ bookId, kind })
    .include("files", (f) => f.orderBy((x) => x.fileName.asc()))
    .first();

export async function deleteEditionFile(
  bookId: number,
  fileId: number,
): Promise<boolean> {
  const file = await db.orm.public.BookFile.whereUnique({ id: fileId })
    .where((f) => f.edition.some({ bookId }))
    .select("id")
    .first();
  if (!file) return false;
  requireRow(
    await db.orm.public.BookFile.whereUnique({ id: file.id }).deleteFirst(),
  );
  return true;
}
