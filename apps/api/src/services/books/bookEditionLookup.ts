import { db } from "@rawkoon/api/db/kysely";

import type { BookEditionKind } from "@rawkoon/shared/types";

export const findBookEditionId = async (
  bookId: number,
  kind: BookEditionKind,
): Promise<number | null> =>
  (
    await db
      .selectFrom("bookEditions")
      .select("id")
      .where("bookId", "=", bookId)
      .where("kind", "=", kind)
      .executeTakeFirst()
  )?.id ?? null;
