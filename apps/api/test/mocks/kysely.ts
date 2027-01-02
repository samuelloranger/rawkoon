import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from "kysely";
import { plugins } from "@rawkoon/api/db/createKysely";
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
    plugins,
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
                const rows = (await answer(q)) as R[];
                return { rows, numAffectedRows: BigInt(rows.length) };
              },
              async *streamQuery(): AsyncGenerator<never> {},
            };
          }
        })(),
    },
  });
  return { db, queries };
}

export type FakeQuery = Query & {
  /** Inserted or updated columns; for several rows, the first one. */
  values: Record<string, unknown>;
  /** Conditions by column: `id` for `id = $1`, `"id !="`, `"id in"`, `"id like"` for the others. */
  where: Record<string, unknown>;
};
type Row = object | null | undefined;
type Handler = (query: FakeQuery) => Row | Row[] | Promise<Row | Row[]>;

/**
 * A fake database with one handler per verb and table, such as
 * `"select users"` or `"delete ba_sessions"`. A handler returns the row or rows
 * the query answers with, which is also the number of rows it changed.
 * A query without a handler answers with no rows.
 */
export function fakeTables(handlers: Record<string, Handler>) {
  return fakeKysely(async (query) => {
    const described = describeQuery(query);
    const result = await handlers[described.name]?.(described);
    return [result].flat().filter((row) => row != null);
  });
}

function describeQuery(query: Query): FakeQuery & { name: string } {
  const { parameters } = query;
  const sql = withoutSubqueries(query.sql);
  const verb = sql.match(/^\w+/)?.[0] ?? "";
  const table = sql.match(/(?:from|into|update) "(\w+)"/)?.[1] ?? "";
  const [head = "", ...rest] = sql.split(" where ");
  const param = (n: string) => parameters[Number(n) - 1];

  const values: Record<string, unknown> = {};
  if (verb === "insert") {
    const [, columns = "", row = ""] =
      head.match(/\(([^)]*)\) values \(([^)]*)\)/) ?? [];
    const params = row.split(", ");
    columns.split(", ").forEach((column, i) => {
      values[column.replaceAll('"', "")] = param(params[i]!.slice(1));
    });
  } else if (verb === "update") {
    for (const [, column, n] of head.matchAll(/"(\w+)" = \$(\d+)/g))
      values[column!] = param(n!);
  }

  const where: Record<string, unknown> = {};
  const conditions = rest.join(" where ");
  for (const [, column, op, n] of conditions.matchAll(
    /"(\w+)" (=|!=|<>|<=|>=|<|>|like|ilike) \$(\d+)/g,
  ))
    where[op === "=" ? column! : `${column} ${op}`] = param(n!);
  for (const [, column, op, list] of conditions.matchAll(
    /"(\w+)" (in|not in) \(((?:\$\d+(?:, )?)+)\)/g,
  ))
    where[`${column} ${op}`] = list!.split(", ").map((n) => param(n.slice(1)));
  for (const [, column, op] of conditions.matchAll(
    /"(\w+)" (is(?: not)?) null/g,
  ))
    where[`${column} ${op}`] = null;

  return { ...query, name: `${verb} ${table}`, values, where };
}

function withoutSubqueries(sql: string): string {
  const start = sql.indexOf("(select ");
  if (start === -1) return sql;
  let end = start;
  let depth = 0;
  do {
    if (sql[end] === "(") depth++;
    if (sql[end] === ")") depth--;
    end++;
  } while (depth > 0 && end < sql.length);
  return withoutSubqueries(`${sql.slice(0, start)}()${sql.slice(end)}`);
}
