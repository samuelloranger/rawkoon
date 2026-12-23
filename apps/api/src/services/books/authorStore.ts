import { db } from "@rawkoon/api/db/client";
import { requireRow } from "@rawkoon/api/db/errors";
import { ilikeExactPattern } from "@rawkoon/api/utils/ilikeExactPattern";

// The scalar columns every author response carries.
const authorColumns = [
  "id",
  "googleAuthorName",
  "sortName",
  "imageUrl",
  "bio",
  "monitored",
  "monitorFrom",
  "monitorEditionKinds",
  "monitorLanguages",
  "bookQualityProfileId",
  "lastCheckedAt",
] as const;

// Keeps the Prisma 7 `_count.bookLinks` shape the author route maps from.
const withBookCount = <T extends { bookLinks: number }>({
  bookLinks,
  ...row
}: T) => ({ ...row, _count: { bookLinks } });

export type AuthorMonitoringUpdate = {
  monitored?: boolean;
  monitorFrom?: Date | null;
  monitorEditionKinds?: string[];
  monitorLanguages?: string[];
  bookQualityProfileId?: number | null;
};

export const listAuthors = async () =>
  (
    await db.orm.public.Author.select(...authorColumns)
      .include("bookLinks", (l) => l.count())
      // Monitored first — the list's job is to show what is being watched.
      .orderBy((a, { fns }) =>
        fns.raw`${a.monitored}`.returns("pg/bool@1").desc(),
      )
      .orderBy((a) => a.sortName.asc())
      .all()
  ).map(withBookCount);

export const searchAuthorsByName = async (q: string) =>
  (
    await db.orm.public.Author.where((a) =>
      a.googleAuthorName.ilike(`%${ilikeExactPattern(q)}%`),
    )
      .select(...authorColumns)
      .include("bookLinks", (l) => l.count())
      .orderBy((a, { fns }) =>
        fns.raw`${a.monitored}`.returns("pg/bool@1").desc(),
      )
      .orderBy((a) => a.sortName.asc())
      .limit(50)
      .all()
  ).map(withBookCount);

export const findAuthorMonitorState = (id: number) =>
  db.orm.public.Author.whereUnique({ id })
    .select("id", "monitored", "monitorFrom")
    .first();

export const updateAuthorMonitoring = async (
  id: number,
  update: AuthorMonitoringUpdate,
) =>
  withBookCount(
    requireRow(
      await db.orm.public.Author.whereUnique({ id })
        .select(...authorColumns)
        .include("bookLinks", (l) => l.count())
        .updateFirst({
          // @updatedAt is set on every update in Prisma 7, even an empty one; Prisma 8 skips an empty update.
          updatedAt: new Date(),
          ...(update.monitored !== undefined
            ? { monitored: update.monitored }
            : {}),
          ...(update.monitorFrom !== undefined
            ? { monitorFrom: update.monitorFrom }
            : {}),
          ...(update.monitorEditionKinds !== undefined
            ? { monitorEditionKinds: update.monitorEditionKinds }
            : {}),
          ...(update.monitorLanguages !== undefined
            ? { monitorLanguages: update.monitorLanguages }
            : {}),
          ...(update.bookQualityProfileId !== undefined
            ? { bookQualityProfileId: update.bookQualityProfileId }
            : {}),
        }),
    ),
  );
