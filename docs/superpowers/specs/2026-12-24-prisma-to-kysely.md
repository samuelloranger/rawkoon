# Prisma to Kysely

Goal: no Prisma package, command, schema file or generated client anywhere in the repository. The API queries Postgres
through Kysely, and migrations are plain SQL files applied by a small runner of our own.

## How it ships

- `feat/kysely` is the integration branch. Each lane below is its own pull request **into that branch**, small enough to review.
- `main` stays entirely on Prisma 7 until every phase is done, then receives one merge. It never holds both clients.
- Merge `main` into `feat/kysely` before each lane starts. A Prisma query added on `main` meanwhile is ported in that merge.
- Schema changes on `main` keep using Prisma migrations until the final merge; rerun `bun run db:types` after merging them.

## State

| Phase | What | Status |
|---|---|---|
| 1 | Client, generated types, test fake, comparison script; RSS poll, library list and export | done |
| 2 | Shared rules: ids, `updated_at`, errors, transactions | done |
| 3 | Sign-in on better-auth's Kysely adapter, user lookups, OIDC providers, user administration | done |
| 4 | Port every remaining query, script and test, lane by lane | to do |
| 5 | Plain SQL migrations | to do |
| 6 | Delete Prisma | to do |

Remaining: about 230 source files mention Prisma, and about 150 test files.

## Phase 2: what Prisma did for us

| Prisma did | Replacement |
|---|---|
| Generated ids in the client (`User`, `OidcProvider` and the six `Ba*` tables) | `crypto.randomUUID()` in the insert. The column has no default, so the generated type makes it required |
| Set `updated_at` on every write (26 tables) | Inserts: required by the type. Updates: `touch(db, "table")`, an `updateTable` that already sets it. A test fails on a bare `updateTable` of one of those tables |
| Error codes `P2002`, `P2003`, `P2025` | `isUniqueViolation` (23505) and `isForeignKeyViolation` (23503) in `db/errors.ts`; `executeTakeFirstOrThrow` for a missing row, mapped to 404 where it is today |
| Ignored `undefined` in a filter | Explicit `$if` or a conditional `where` |
| Dates and big integers inside nested results | `jsonTimestamp()`, and big integers cast to text in the JSON |

A unique violation aborts a Postgres transaction: catch it outside, or use `onConflict`.
Inside a transaction every helper receives `trx`. One that uses `db` runs outside it and needs a second connection: enough of
them at once exhaust the pool. Prisma ended such a transaction after 5 seconds; Kysely has no limit, so the pool gives up after 10.

## Phase 3: sign-in

Two things Prisma hid:

- better-auth's `"uuid"` ids are left to Postgres by the Kysely adapter, and these columns have no default. `generateId` creates them.
- better-auth never writes `ba_device_codes.updated_at`; Prisma did. A migration gives it a default.

better-auth compares the tables with its own schema and refuses **every** sign-in when a required column is one it does not
write. A column added to a `ba_*` table therefore needs a default or must be nullable.

Compared with `main` on a real database: password, bearer, API key, passkey (real signatures), OIDC, Jellyfin and TV sign-in,
invitations, roles, password changes. Also sessions, keys and passkeys created by `main` and used here, and the reverse.

## Phase 4: lanes

| Lane | Area |
|---|---|
| A | settings, integrations, OIDC, quality profiles, custom formats, indexers, AI provider |
| B | users, account, admin, notifications, middleware |
| C | media requests, dashboard, calendar, discover, home |
| D | transcode, clips, shelves |
| E | books |
| F | library, attention, integrity, medias, TMDB refresh |
| G | downloads, grab, media grabber, post-processor, seeding: last of the services, because a mistake here deletes files |
| H | workers, jobs, doctor, scripts, seeds and the endpoint sweep |

Conventions: database column names are used directly, aliased only where a shared mapper needs the old name.
Put a query in a `*Queries.ts` file when it is long or shared; otherwise keep it inline.

Every lane passes before it merges:

1. Typecheck, lint, format, knip, and the full API suite with no assertion dropped.
2. The endpoint sweep on a real database, all routes.
3. Old and new code compared on random data for each query that filters, sorts, updates or deletes, in more than one time zone.
4. Every raw SQL query run on a real database, through each branch that changes its text.
5. An independent review.

In tests, `fakeTables({ "select users": () => row })` answers by verb and table, and gives each handler the query's `values` and
`where`. Users come from `services/account/users.ts`.

`fakeKysely` does not check SQL, so a green unit test proves nothing about a query.

## Phase 5: migrations

- Move `prisma/migrations/*/migration.sql` to `migrations/`, unchanged. History is not rewritten.
- `src/db/migrate.ts` applies the missing files in name order, each in its own transaction, under an advisory lock.
- **Keep the `_prisma_migrations` table as the record**, same columns and checksums. Existing installs then need no
  conversion, and an older image still starts after a rollback. Only the table name survives, and it is documented.
- A failed migration stops the start, stays recorded as failed, and prints the file and the Postgres error.
- Keep the pre-migration dump, the `0_init` baseline for a database that has tables but no record, and the doctor check.
- `entrypoint.sh` waits for the database without the Prisma command.
- `db:types` regenerates the types; CI fails when they differ from the migrated database.

Prove with the built image, offline: an empty database, one many migrations behind, one without a record, one with a
failed migration, two containers starting together, `?schema=` in the URL, then the previous image on the result. The final
schema is compared with the one Prisma produces.

## Phase 6: delete

Packages (`prisma`, `@prisma/client`, `@prisma/adapter-pg`), `prisma/`, `prisma.config.ts`, the `postinstall` step, the
Dockerfile and workflow steps, Makefile targets, and the mentions in the documentation. `parity/` goes too, once the final
comparison has run. `db:studio` has no replacement; use any Postgres client.

Done when `git grep -i prisma` finds only `_prisma_migrations`, the text of old migrations and old specs.

## Before the final merge

- Compare all read endpoints, old image against new, on the same copy of realistic data.
- Repeat the speed measurements on a large library. One timing run in the trial stalled once and never again; watch for
  pool exhaustion or a query without a timeout.
- Exercise one real download and import by hand.
- The merge deploys, so it waits for the maintainer.

## Risks

- Kysely is not 1.0. Pin the exact version, and upgrade it alone.
- `pg` parser settings are global to the process. They live in `createKysely.ts` only.
- The *unpaged* library list now finds localized titles in a search, where it used to match only the English title.
