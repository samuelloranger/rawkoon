import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from "kysely";
import type { DB } from "@rawkoon/api/db/types";

type Query = { sql: string; parameters: readonly unknown[] };

/**
 * A Kysely client with no database: `answer` gets each compiled query and
 * returns its rows. `queries` lists what was sent.
 */
export function fakeKysely(
  answer: (query: Query) => unknown[] | Promise<unknown[]> = () => [],
) {
  const queries: Query[] = [];
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (k) => new PostgresIntrospector(k),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createDriver: () =>
        new (class extends DummyDriver {
          override async acquireConnection() {
            return {
              async executeQuery<R>(q: Query) {
                queries.push({ sql: q.sql, parameters: q.parameters });
                return { rows: (await answer(q)) as R[] };
              },
              async *streamQuery(): AsyncGenerator<never> {},
            };
          }
        })(),
    },
  });
  return { db, queries };
}
