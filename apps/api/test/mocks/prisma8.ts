/**
 * Fake Prisma 8 client for tests. Queries are built by the real client, so an
 * unknown field, relation or `undefined` filter fails as it would in production;
 * only execution is replaced, by the handlers a test passes per model.
 *
 *   const { db } = fakeDb({ User: { first: (q) => rows.find(q.matches) ?? null } });
 *   mock.module("@rawkoon/api/db/client", () => ({ db }));
 */
import postgres from "@prisma/orm-postgres/runtime";
import { contractFromJson } from "@prisma/orm-postgres/static";
import type { Contract } from "../../src/db/contract/contract.d.ts";
import contractJson from "../../src/db/contract/contract.json" with {
  type: "json",
};

type Row = Record<string, unknown>;
// The client's internal query AST has no exported type.
type Ast = any;

export interface FakeQuery {
  /** Top-level equality filters by field name: `.where({ id: 5 })` gives `{ id: 5 }`. */
  eq: Row;
  /** Evaluates every filter against an in-memory row. Relation filters throw: match those by hand. */
  matches: (row: Row) => boolean;
  orderBy: { field: string; dir: "asc" | "desc" }[];
  limit?: number;
  offset?: number;
  select?: string[];
  include: string[];
  /** Raw client state, for anything the fields above do not cover. */
  state: Ast;
}

type Handler = (...args: never[]) => unknown;

export interface FakeModel {
  all?: Handler;
  first?: Handler;
  count?: Handler;
  /** Receives (fn, field, query) for sum/avg/min/max. */
  aggregate?: Handler;
  /** Receives (fields, query) and returns the finished groups. */
  groupBy?: Handler;
  create?: Handler;
  /** Receives (rows, query, options); answers both createAll and createAndCount. */
  createAll?: Handler;
  upsert?: Handler;
  updateFirst?: Handler;
  /** Receives (data, query); returns the rows or a count, for updateAll and updateAndCount. */
  updateAll?: Handler;
  deleteFirst?: Handler;
  /** Receives (query); returns the rows or a count, for deleteAll and deleteAndCount. */
  deleteAll?: Handler;
}

export interface FakeRaw {
  /** Receives (sql, params) for `db.query(plan)` and returns rows. */
  query?: Handler;
  /** Receives (sql, params) for `db.execute(plan)` and returns the affected count. */
  execute?: Handler;
}

const real = postgres({
  contract: contractFromJson<Contract>(contractJson),
  url: "postgresql://fake:fake@127.0.0.1:1/fake",
});

const models: Ast = contractJson.domain.namespaces.public.models;

function fieldNames(model: string): Map<string, string> {
  const fields: Record<string, { column: string }> =
    models[model].storage.fields;
  return new Map(Object.entries(fields).map(([f, s]) => [s.column, f]));
}

function likeRegex(pattern: string, flags: string): RegExp {
  const source = pattern.replace(
    /\\(.)|([%_])|([^\\%_])/gs,
    (_, esc, wild, ch) =>
      wild
        ? wild === "%"
          ? ".*"
          : "."
        : (esc ?? ch).replace(/[^\w]/g, "\\$&"),
  );
  return new RegExp(`^${source}$`, `s${flags}`);
}

const comparable = (v: unknown) => (v instanceof Date ? v.getTime() : v);

/** SQL logic: a comparison with NULL is null (unknown), and only true matches. */
function evaluate(
  node: Ast,
  row: Row,
  names: Map<string, string>,
): boolean | null {
  const value = (n: Ast): unknown => {
    if (n.kind === "column-ref") return row[names.get(n.column) ?? n.column];
    if (n.kind === "param-ref") return n.value;
    if (n.kind === "list") return n.values.map(value);
    throw new Error(`fakeDb cannot evaluate a "${n.kind}" operand`);
  };
  switch (node.kind) {
    case "and": {
      const results = node.exprs.map((e: Ast) => evaluate(e, row, names));
      if (results.includes(false)) return false;
      return results.includes(null) ? null : true;
    }
    case "or": {
      const results = node.exprs.map((e: Ast) => evaluate(e, row, names));
      if (results.includes(true)) return true;
      return results.includes(null) ? null : false;
    }
    case "not": {
      const result = evaluate(node.expr, row, names);
      return result === null ? null : !result;
    }
    case "null-check":
      return ((value(node.expr) ?? null) === null) === node.isNull;
    case "operation": {
      const text = value(node.self);
      if (node.method !== "ilike") break;
      return typeof text === "string"
        ? likeRegex(String(value(node.args[0])), "i").test(text)
        : null;
    }
    case "binary": {
      if (node.op === "like") {
        const text = value(node.left);
        return typeof text === "string"
          ? likeRegex(String(value(node.right)), "").test(text)
          : null;
      }
      const left = comparable(value(node.left)) as number;
      const right = value(node.right);
      if (left === null || left === undefined) return null;
      if (node.op === "in" || node.op === "notIn") {
        const listed = (right as unknown[]).map(comparable).includes(left);
        return listed === (node.op === "in");
      }
      const other = comparable(right) as number;
      if (other === null || other === undefined) return null;
      if (node.op === "eq") return left === other;
      if (node.op === "neq") return left !== other;
      if (node.op === "gt") return left > other;
      if (node.op === "gte") return left >= other;
      if (node.op === "lt") return left < other;
      if (node.op === "lte") return left <= other;
    }
  }
  throw new Error(
    `fakeDb cannot evaluate a "${node.method ?? node.op ?? node.kind}" filter; match it by hand from query.state`,
  );
}

function describeQuery(model: string, state: Ast): FakeQuery {
  const names = fieldNames(model);
  const flat = (f: Ast): Ast[] =>
    f.kind === "and" ? f.exprs.flatMap(flat) : [f];
  const filters: Ast[] = state.filters.flatMap(flat);
  const eq: Row = {};
  for (const f of filters) {
    if (f.kind === "binary" && f.op === "eq" && f.right.kind === "param-ref")
      eq[names.get(f.left.column) ?? f.left.column] = f.right.value;
    if (f.kind === "null-check" && f.isNull)
      eq[names.get(f.expr.column) ?? f.expr.column] = null;
  }
  return {
    eq,
    matches: (row) => filters.every((f) => evaluate(f, row, names) === true),
    orderBy: (state.orderBy ?? []).map((o: Ast) => ({
      field: names.get(o.expr.column) ?? o.expr.column,
      dir: o.dir,
    })),
    limit: state.limit,
    offset: state.offset,
    select: state.selectedFields?.map((c: string) => names.get(c) ?? c),
    include: state.includes.map((i: Ast) => i.relationName),
    state,
  };
}

/** Resolves callback data: `fns.add(p.views, 1)` becomes `{ add: ["views", 1] }`. */
function resolveData(data: unknown): unknown {
  if (typeof data !== "function") return data;
  const field = new Proxy({}, { get: (_, key) => key });
  const fns = new Proxy(
    {},
    {
      get:
        (_, name) =>
        (...args: unknown[]) => ({ [name]: args }),
    },
  );
  return data(field, { fns });
}

const asCount = (r: unknown) => (Array.isArray(r) ? r.length : (r as number));
const asRows = (r: unknown) => (Array.isArray(r) ? r : []);

function fakeCollection(model: string, inner: Ast, handlers: FakeModel): Ast {
  const query = () => describeQuery(model, inner.state);
  const call = async (
    name: keyof FakeModel,
    args: unknown[],
    fallback: unknown,
  ) => {
    const handler = handlers[name] as
      | ((...a: unknown[]) => unknown)
      | undefined;
    return handler ? handler(...args) : fallback;
  };
  const aggregator = new Proxy(
    {},
    {
      get: (_, fn) => (field?: string) =>
        fn === "count" || fn === "countBigInt"
          ? call("count", [query()], 0)
          : call("aggregate", [fn, field, query()], null),
    },
  );
  const requireFilter = (name: string) => {
    if (!inner.state.whereCalled && !inner.state.whereAll)
      throw new Error(`${name}() on ${model} needs a where() first`);
  };
  const first = () => call("first", [query()], null);
  const terminals: Record<string, (...args: Ast[]) => unknown> = {
    all: () => call("all", [query()], []),
    first: (filter?: Ast) =>
      filter === undefined
        ? first()
        : fakeCollection(model, inner.where(filter), handlers).first(),
    firstOrThrow: async () => {
      const row = await first();
      if (row === null || row === undefined)
        throw Object.assign(new Error("No rows"), { code: "RUNTIME.NO_ROWS" });
      return row;
    },
    aggregate: async (build) => {
      const entries = Object.entries(build(aggregator));
      return Object.fromEntries(
        await Promise.all(entries.map(async ([k, v]) => [k, await v])),
      );
    },
    groupBy: (...fields) => {
      const grouped: Ast = {
        having: () => grouped,
        orderBy: () => grouped,
        limit: () => grouped,
        aggregate: () => call("groupBy", [fields, query()], []),
      };
      return grouped;
    },
    create: (data) => call("create", [data, query()], { id: 1, ...data }),
    createAll: async (rows, options) =>
      asRows(await call("createAll", [rows, query(), options], rows)),
    createAndCount: async (rows, options) =>
      asCount(await call("createAll", [rows, query(), options], rows)),
    upsert: (args) =>
      call("upsert", [args, query()], { id: 1, ...args.create }),
    updateFirst: async (data) => {
      requireFilter("updateFirst");
      return call("updateFirst", [resolveData(data), query()], { id: 1 });
    },
    updateAll: async (data) => {
      requireFilter("updateAll");
      return asRows(await call("updateAll", [resolveData(data), query()], []));
    },
    updateAndCount: async (data) => {
      requireFilter("updateAndCount");
      return asCount(await call("updateAll", [resolveData(data), query()], 0));
    },
    deleteFirst: async () => {
      requireFilter("deleteFirst");
      return call("deleteFirst", [query()], { id: 1 });
    },
    deleteAll: async () => {
      requireFilter("deleteAll");
      return asRows(await call("deleteAll", [query()], []));
    },
    deleteAndCount: async () => {
      requireFilter("deleteAndCount");
      return asCount(await call("deleteAll", [query()], 0));
    },
  };
  return new Proxy(inner, {
    get(target, key) {
      if (typeof key === "string" && Object.hasOwn(terminals, key))
        return terminals[key];
      const member = Reflect.get(target, key, target);
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        const next = member.apply(target, args);
        return next && typeof next === "object" && "state" in next
          ? fakeCollection(model, next, handlers)
          : next;
      };
    },
  });
}

export function fakeDb(
  handlers: Record<string, FakeModel> = {},
  raw: FakeRaw = {},
) {
  for (const model of Object.keys(handlers))
    if (!models[model]) throw new Error(`fakeDb: unknown model "${model}"`);
  const run = async (
    handler: Handler | undefined,
    plan: Ast,
    none: unknown,
  ) => {
    if (!handler) return none;
    const { sql, params } = real.toSql(plan) as Ast;
    return (handler as (...a: unknown[]) => unknown)(sql, params);
  };
  const db: Ast = {
    orm: {
      public: new Proxy(
        {},
        {
          get: (_, model) =>
            typeof model === "string" && models[model]
              ? fakeCollection(
                  model,
                  (real.orm.public as Ast)[model],
                  handlers[model] ?? {},
                )
              : undefined,
        },
      ),
    },
    contract: real.contract,
    sql: real.sql,
    raw: real.raw,
    query: (plan: Ast) => run(raw.query, plan, []),
    execute: async (plan: Ast) => ({
      affectedRows: await run(raw.execute, plan, 0),
    }),
    transaction: async (fn: (tx: Ast) => unknown) => fn(db),
    close: async () => {},
  };
  return { db };
}
