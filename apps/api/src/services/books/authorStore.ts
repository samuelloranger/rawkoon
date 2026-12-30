import type { ExpressionBuilder } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import type { DB } from "@rawkoon/api/db/types";
import { containsLikePattern } from "@rawkoon/api/utils/likePattern";

/** The book count is a correlated subquery; Postgres returns it as a bigint. */
const bookLinkCount = (eb: ExpressionBuilder<DB, "authors">) =>
  eb
    .selectFrom("bookAuthors")
    .select(eb.fn.countAll().as("n"))
    .whereRef("bookAuthors.authorId", "=", "authors.id")
    .as("bookLinks");

const authorSelection = (eb: ExpressionBuilder<DB, "authors">) =>
  [
    "authors.id",
    "authors.googleAuthorName",
    "authors.sortName",
    "authors.imageUrl",
    "authors.bio",
    "authors.monitored",
    "authors.monitorFrom",
    "authors.monitorEditionKinds",
    "authors.monitorLanguages",
    "authors.bookQualityProfileId",
    "authors.lastCheckedAt",
    bookLinkCount(eb),
  ] as const;

export type AuthorRecord = {
  id: number;
  googleAuthorName: string;
  sortName: string | null;
  imageUrl: string | null;
  bio: string | null;
  monitored: boolean;
  monitorFrom: Date | null;
  monitorEditionKinds: string[];
  monitorLanguages: string[];
  bookQualityProfileId: number | null;
  lastCheckedAt: Date | null;
  _count: { bookLinks: number };
};

type AuthorSelected = Omit<AuthorRecord, "_count"> & { bookLinks: unknown };

const toRecord = ({ bookLinks, ...row }: AuthorSelected): AuthorRecord => ({
  ...row,
  _count: { bookLinks: Number(bookLinks) },
});

export type AuthorMonitoringUpdate = {
  monitored?: boolean;
  monitorFrom?: Date | null;
  monitorEditionKinds?: string[];
  monitorLanguages?: string[];
  bookQualityProfileId?: number | null;
};

export const listAuthors = async (): Promise<AuthorRecord[]> =>
  (
    await db
      .selectFrom("authors")
      .select(authorSelection)
      // Monitored first — the list's job is to show what is being watched.
      .orderBy("authors.monitored", "desc")
      .orderBy("authors.sortName", "asc")
      .execute()
  ).map(toRecord);

export const searchAuthorsByName = async (q: string): Promise<AuthorRecord[]> =>
  (
    await db
      .selectFrom("authors")
      .select(authorSelection)
      .where(
        "authors.googleAuthorName",
        "ilike",
        containsLikePattern(q) ?? "%%",
      )
      .orderBy("authors.monitored", "desc")
      .orderBy("authors.sortName", "asc")
      .limit(50)
      .execute()
  ).map(toRecord);

export const findAuthorMonitorState = async (id: number) =>
  (await db
    .selectFrom("authors")
    .select(["authors.id", "authors.monitored", "authors.monitorFrom"])
    .where("authors.id", "=", id)
    .executeTakeFirst()) ?? null;

export const updateAuthorMonitoring = async (
  id: number,
  update: AuthorMonitoringUpdate,
): Promise<AuthorRecord> => {
  const fields = {
    ...(update.monitored !== undefined ? { monitored: update.monitored } : {}),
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
  };
  // An empty update leaves updated_at alone but still throws on a missing row.
  if (Object.keys(fields).length === 0) {
    return toRecord(
      await db
        .selectFrom("authors")
        .select(authorSelection)
        .where("authors.id", "=", id)
        .executeTakeFirstOrThrow(),
    );
  }
  return toRecord(
    await touch(db, "authors")
      .set(fields)
      .where("authors.id", "=", id)
      .returning(authorSelection)
      .executeTakeFirstOrThrow(),
  );
};
