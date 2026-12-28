import type { Kysely, UpdateQueryBuilder, UpdateResult } from "kysely";
import type { DB } from "@rawkoon/api/db/types";

type TouchedTable = {
  [T in keyof DB]: "updatedAt" extends keyof DB[T] ? T : never;
}[keyof DB];

/** `updateTable` for a table with `updatedAt`, which it sets to now. */
export function touch<T extends TouchedTable>(
  client: Kysely<DB>,
  table: T,
): UpdateQueryBuilder<DB, T, T, UpdateResult> {
  const query = client
    .updateTable(table as "users")
    .set({ updatedAt: new Date() });
  return query as unknown as UpdateQueryBuilder<DB, T, T, UpdateResult>;
}
