import { type RawBuilder, sql } from "kysely";

/** A value for a `jsonb` column. Without it, pg sends an array as a Postgres array. */
export const jsonb = <T>(value: T): RawBuilder<T> =>
  sql<T>`${JSON.stringify(value)}::jsonb`;

/** Rows in groups small enough for one insert: Postgres allows 65,535 values per statement. */
export function* chunks<T>(rows: readonly T[], size = 1000): Generator<T[]> {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}

/** The operator that matches a column to a value that may be null. */
export const equals = (value: unknown) => (value == null ? "is" : "=");
