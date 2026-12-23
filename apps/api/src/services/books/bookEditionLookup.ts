import { db } from "@rawkoon/api/db/client";

import type { BookEditionKind } from "@rawkoon/shared/types";

export const findBookEditionId = async (
  bookId: number,
  kind: BookEditionKind,
): Promise<number | null> => {
  const edition = await db.orm.public.BookEdition.where({ bookId, kind })
    .select("id")
    .first();
  return edition?.id ?? null;
};
