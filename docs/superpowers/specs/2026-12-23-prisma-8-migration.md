# Prisma 7 to 8 migration

Prisma 8 is a new client, not a version bump: `@prisma/client` has no version 8. Every query now runs on Prisma 8.
Prisma 7 stays as the migration tool only, and is supported until June 2028.

## State

| Phase | What | Status |
|---|---|---|
| 1 | Prisma 7 moves to the `prisma7` command and `prisma7.config.ts` | done |
| 2 | Prisma 8 client (`src/db/client.ts`), contract, list-column migration, error helpers, test fake | done |
| 3 | Convert every query, script and test; remove `@prisma/client` | done |
| 4a | better-auth and the auth middleware on `@prisma/orm-better-auth` | done |
| 4b | Prisma 8 owns migrations | to do |
| 5 | Remove the `prisma7` command and `schema.prisma` | to do |

Until phase 4, `prisma/schema.prisma` and `prisma7 migrate` still own the database. Mirror each schema change in
`prisma/contract.prisma`, then run `bun run db:contract`. CI runs `prisma db verify`, which fails when the two disagree.

Phase 4 has to handle: self-hosted databases at any earlier migration (Prisma 7 must finish its history before the
database is signed), the `0_init` baseline fallback and `preMigrateBackup.ts`, the doctor's `_prisma_migrations` check,
operator classes for the three trigram indexes in the baseline, partial indexes and triggers created in raw SQL, and
PostgreSQL 15 as the minimum version. Until the database is signed, Prisma 8 logs `CONTRACT.SIGNATURE_MISSING` once per start.

## Converting a file

Import `db` from `@rawkoon/api/db/client`. Models are `db.orm.public.<Model>`, named as in `schema.prisma`.
Reference examples: `services/qualityProfiles/qualityProfileStore.ts`, `services/customFormats/customFormatStore.ts` and
the tests `routes/quality-profiles/index.test.ts`, `routes/custom-formats/index.test.ts`.

| Prisma 7 | Prisma 8 |
|---|---|
| `findMany({ where, orderBy, take, skip })` | `.where(...).orderBy((r) => r.name.asc()).limit(n).offset(n).all()` |
| `findUnique` / `findFirst` | `.whereUnique({ id }).first()` / `.where(...).first()` |
| `findUniqueOrThrow` / `findFirstOrThrow` | same with `.firstOrThrow()` |
| `select: { id: true }` | `.select("id")` |
| `include: { a: { where, orderBy, include } }` | `.include("a", (a) => a.where(...).orderBy(...).include("b"))` |
| `select` with a relation inside | `.select("id").include("a", (a) => a.select("name"))` |
| `_count: { select: { a: true } }` | `.include("a", (a) => a.count())`; the count is then `row.a`, not `row._count.a` |
| `create({ data })` | `.create(data)` |
| `createMany` (+ `skipDuplicates`) | `.createAndCount(rows)` (+ `{ onConflict: "skip" }`) |
| `update({ where, data })` | `requireRow(await ....whereUnique(where).updateFirst(data))` |
| `updateMany` / `deleteMany` | `.where(...).updateAndCount(data)` / `.where(...).deleteAndCount()`; returns a number, not `{ count }` |
| `delete({ where })` | `requireRow(await ....whereUnique(where).deleteFirst())` |
| `deleteMany()` without a filter | `.where(all()).deleteAndCount()` |
| `upsert({ where: { k }, create, update })` | `.upsert({ create, update, conflictOn: ["k"] })`; every `conflictOn` field must be in `create` with the `where` value |
| `count({ where })` | `(await ....where(...).aggregate((a) => ({ n: a.count() }))).n` |
| `aggregate` / `groupBy` | `.aggregate((a) => ({ total: a.sum("x") }))` / `.groupBy("k").aggregate((a) => ({ n: a.count() }))` |
| `{ increment: 1 }` | `.updateFirst((r, { fns }) => ({ x: fns.add(r.x, 1) }))` |
| `{ gt }`, `{ in }`, `{ not: null }`, `{ not: v }` | `.where((r) => r.x.gt(v))`, `.in([...])`, `.isNotNull()`, `.neq(v)` |
| `contains` / `startsWith`, `mode: "insensitive"` | `.like("%x%")` / `.like("x%")`, `.ilike(...)` |
| `OR` / `AND` / `NOT` | `or(...)`, `and(...)`, `not(...)` from `@prisma/orm-postgres/orm-client` |
| relation filter `some` / `none` / `is` | `r.rel.some((x) => ...)` / `.none(...)`; `.some(...)` also works on a to-one relation |
| `$transaction(async (tx) => ...)` and `$transaction([...])` | `db.transaction(async (tx) => ...)`, with `tx.orm.public.X` |
| `$queryRaw` | `db.query(db.raw.sql\`...\`.returnsRow({ id: db.sql.public.table_name.columns.id, n: "pg/int8number@1" }).build())` |
| `$executeRaw` | `(await db.execute(db.raw.sql\`...\`.affectedCount().build())).affectedRows` |
| `Prisma.UserGetPayload<...>`, `User` | `Shape<Models.public_User, {...}>`, `Scalars<Models.public_User>` from `@rawkoon/api/db/types` |
| `Prisma.InputJsonValue`, `Prisma.JsonValue` | `Json` from `@rawkoon/api/db/types` |
| `code === "P2002"` / `"P2003"` / `"P2025"` | `isUniqueViolation(e)` / `isForeignKeyViolation(e)` / `isRecordNotFound(e)` from `@rawkoon/api/db/errors` |

### Behaviour that changes silently

1. **A missing row no longer throws.** `updateFirst` and `deleteFirst` return `null`. Wrap them in `requireRow(...)` so
   callers and the 404 handler behave as before. Leave it out only where the old code swallowed the error
   (`.catch(() => null)`).
2. **`undefined` in a filter throws.** Prisma 7 dropped it. Use `.with((q) => x !== undefined && q.where({ x }))`. For a
   required value, leave `.where({ x })`. `undefined` in `create`/`updateFirst` data is still ignored.
3. **`orderBy` twice adds a second key**; `where` twice means AND.
4. **`cursor` excludes the cursor row**: drop `skip: 1`.
5. **`@db.Date` fields** (`movieReleaseDate`, `airDate`, `BookListeningDaily.day`) read and write `"YYYY-MM-DD"` strings, not `Date`.
   Convert at the query so the function returns what it returned before.
6. **An error inside a transaction aborts it**, as before. Catch a unique violation outside `db.transaction`.
7. **A transaction covers what receives it.** Inside `db.transaction`, pass `tx` to every helper; one that uses `db` runs
   outside the transaction.
8. **Raw SQL parameters:** wrap a `Date` as `param(date, { codecId: "pg/timestamp-date@1" })`, from
   `@prisma/orm-postgres/runtime`. `Prisma.join(ids)` has no equivalent: prefer the ORM's `.in(ids)`. Use `"pg/int8number@1"`
   for a count read as a number and `"pg/int8@1"` for a bigint.
9. **Lists and JSON are read-only types.** Widen the consumer's parameter to `readonly string[]`; do not cast.
10. **`whereUnique` refuses some `@unique` fields** (for example `User.jellyfinUserId`, `OidcProvider.slug`), because the
    contract sees a unique index rather than a unique key. Use `.where({ x }).first()`. `conflictOn: ["x"]` still works.
11. **Required to-one relations are typed nullable** in `include`. Wrap them in `requireRow(row.rel)`; do not add a fallback.
12. **Order by a relation's field** with `(m) => m.episode.season.asc()`. NULL ordering matches Prisma 7.
13. **An upsert with `update: {}`** keeps the existing row and returns it, as before.
14. **An update with an empty object does nothing**: `updateAndCount({})` returns 0, where Prisma 7 returned the matched
    count and bumped `updatedAt`. Handle data that can be empty before the call.
15. **`onConflict: "skip"` refuses a row whose unique key has a NULL**. Insert those rows without the option.
16. **`updateFirst` and `deleteFirst` are atomic only when the filter pins a unique key.** Otherwise they select a row, then
    write by id without checking the filter again. Write a claim as `updateAndCount` and compare the returned number.

### Tests

Mock the new module: `mock.module("@rawkoon/api/db/client", () => ({ db }))` with `db` from `fakeDb({...})` in
`test/mocks/prisma8.ts`. Its header documents the handlers. A test keeps every assertion it had: same cases, same expected results. When a test
asserted call arguments (`toHaveBeenCalledWith({ where: ... })`), assert the same facts on the handler's arguments
(`q.eq`, `q.matches`, the data).

## Gates for each lane

`fakeDb` does not check raw SQL. A wrong type id in `param()` or `returnsRow()` passes every test and fails in
production, so run each raw query on a real database, through every branch that changes its SQL, and compare the result
with the Prisma 7 version. Where a filter decides what gets deleted, compare both versions on random rows.

Typecheck, lint, format, the full API suite (test count never drops), and the endpoint sweep on a real database.
