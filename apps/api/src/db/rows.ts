import { type RawBuilder, sql } from "kysely";

type Camel<S extends string> = S extends `${infer Head}_${infer Tail}`
  ? `${Head}${Capitalize<Camel<Tail>>}`
  : S;
type Snake<S extends string> = S extends `${infer C}${infer Rest}`
  ? C extends Lowercase<C>
    ? `${C}${Snake<Rest>}`
    : `_${Lowercase<C>}${Snake<Rest>}`
  : S;

export type CamelRow<T> = {
  [K in keyof T as K extends string ? Camel<K> : K]: T[K];
};
type SnakeRow<T> = {
  [K in keyof T as K extends string ? Snake<K> : K]: T[K];
};

const renameKeys = (row: object, rename: (key: string) => string) =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [rename(key), value]),
  );

/** A row with camelCase keys, for mappers shared with callers. Nested JSON is left alone. */
export const camelRow = <T extends object>(row: T) =>
  renameKeys(row, (key) =>
    key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase()),
  ) as CamelRow<T>;

/** camelCase values as columns, for `values()` and `set()`. */
export const toColumns = <T extends object>(values: T) =>
  renameKeys(values, (key) =>
    key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`),
  ) as SnakeRow<T>;

/** A value for a `jsonb` column. Without it, pg sends an array as a Postgres array. */
export const jsonb = <T>(value: T): RawBuilder<T> =>
  sql<T>`${JSON.stringify(value)}::jsonb`;

/** Rows in groups small enough for one insert: Postgres allows 65,535 values per statement. */
export function* chunks<T>(rows: readonly T[], size = 1000): Generator<T[]> {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
}
