import {
  CamelCasePlugin,
  CompiledQuery,
  HandleEmptyInListsPlugin,
  Kysely,
  type KyselyConfig,
  PostgresDialect,
  replaceWithNoncontingentExpression,
} from "kysely";
import { defaults, Pool, types } from "pg";
import type { DB } from "@rawkoon/api/db/types";

// Timestamp columns hold UTC without a zone; pg would read and write them in local time.
defaults.parseInputDatesAsUTC = true;
const parsers = new Map<number, (text: string) => unknown>([
  [types.builtins.TIMESTAMP, (text) => new Date(`${text.replace(" ", "T")}Z`)],
  [types.builtins.DATE, (text) => new Date(`${text}T00:00:00Z`)],
  [types.builtins.INT8, BigInt],
]);

/** `in ()` is a syntax error in Postgres; an empty list matches nothing. */
export const emptyLists = new HandleEmptyInListsPlugin({
  strategy: replaceWithNoncontingentExpression,
});

/** Code names columns in camelCase, the database in snake_case. Stored JSON is left alone. */
export const plugins = [
  emptyLists,
  new CamelCasePlugin({ maintainNestedObjectKeys: true }),
];

export function createKysely(
  connectionString: string | undefined,
  options: Pick<KyselyConfig, "log"> = {},
): Kysely<DB> {
  const pool = new Pool({
    connectionString,
    // Without it, transactions that each wait for a second connection hang forever.
    connectionTimeoutMillis: 10_000,
    types: {
      getTypeParser: (oid: number, format?: "text" | "binary") =>
        (format !== "binary" && parsers.get(oid)) ||
        types.getTypeParser(oid, format as "text"),
    },
  });
  // An idle connection dropped by Postgres is replaced on the next query, not a crash.
  pool.on("error", (error) =>
    console.error("[db] idle connection lost:", error),
  );
  return new Kysely<DB>({
    dialect: new PostgresDialect({
      pool,
      // Column defaults such as now() must write UTC whatever the server's time zone is.
      onCreateConnection: async (connection) => {
        await connection.executeQuery(CompiledQuery.raw("SET TIME ZONE 'UTC'"));
      },
    }),
    plugins,
    ...options,
  });
}

/** A timestamp that came back inside a JSON aggregate: UTC text without a zone. */
export function jsonTimestamp(text: string): Date {
  return new Date(`${text}Z`);
}
