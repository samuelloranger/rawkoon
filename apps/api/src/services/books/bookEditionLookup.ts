import { db } from "@rawkoon/api/db/kysely";

import type { BookEditionKind } from "@rawkoon/shared/types";

export const findBookEditionId = async (
  bookId: number,
  kind: BookEditionKind,
): Promise<number | null> =>
  (
    await db
      .selectFrom("book_editions")
      .select("id")
      .where("book_id", "=", bookId)
      .where("kind", "=", kind)
      .executeTakeFirst()
  )?.id ?? null;
