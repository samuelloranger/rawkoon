# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Rawkoon is a self-hosted movie/TV library and download manager — a single Docker image that replaces the Radarr/Sonarr/Overseerr stack. It discovers titles through TMDB, searches releases through an indexer (Prowlarr/Jackett), hands grabs to a download client (qBittorrent, Transmission, Deluge), post-processes and imports files into the library, and notifies users (web push, notification channels). The project was formerly named **reelward**; the rename is complete but old clones/remotes may still use the old name. GPL-3.0, published as `ghcr.io/samuelloranger/rawkoon`.

## Repo layout

Bun workspace, `workspaces: ["apps/*"]`. Root `package.json` is the orchestrator — most root scripts are `bun run --filter @rawkoon/<app> …` passthroughs.

| Package | Path | What lives there |
|---|---|---|
| `@rawkoon/api` | `apps/api` | Hono (Bun) HTTP server. `src/routes/*` (one dir per domain), `src/services/*` (business logic — the bulk of the code), `src/workers/*` (BullMQ job handlers), `src/middleware/*` (auth, rate limit), `src/db` (Kysely client, migration runner, ioredis), `migrations/` (plain SQL), `src/scripts/*` (one-off maintenance CLIs). Also serves the built SPA from `./public` in production. |
| `@rawkoon/web` | `apps/web` | React 19 + Vite 8 + Tailwind 4 SPA. TanStack Router (file-based, `src/pages/**`) + TanStack Query, Radix primitives, i18next (`src/locales/{en,fr}`), service worker in `src/sw`. |
| `@rawkoon/shared` | `apps/shared` | Types and pure utils imported by both sides (`@rawkoon/shared/types`, `/utils`, `/constants`). Source-only — no build step, consumed as TS. |
| `@rawkoon/relay` | `apps/relay` | Cloudflare Worker that holds the APNs key and forwards iOS push notifications for self-hosted servers. Stateless. |
| iOS app | `apps/ios` | Native SwiftUI iPhone client (XcodeGen `project.yml`, SwiftPM `Package.swift`); see `.claude/CLAUDE.md`. |

Domain terms live in `GLOSSARY.md`; product intent in `PRODUCT.md`.

## Commands

```bash
bun install                  # root only — workspaces handle the rest
bun run dev:services         # docker compose up db valkey -d  (Postgres 17 :5433, Valkey :6381)
bun run dev:api              # bun --watch, loads root .env, :3000
bun run dev:web              # Vite dev server :5173

bun run test                 # web (vitest) + api (bun test) + shared, in that order
bun run typecheck            # tsc --noEmit (TS 7) in every workspace — the sole typechecker
bun run lint                 # biome lint apps/web apps/api apps/shared
bun run format               # biome format --write apps/web apps/api apps/shared
bun run knip                 # dead code / unused deps
bun run build                # production web build (vite build + tsc project check)
```

`make help` lists Makefile equivalents (`make dev-services`, `make dev-api`, `make lint`, …); they wrap the same scripts with an explicit `-p rawkoon-dev` compose project.

## Database

Postgres 17 via Kysely (`@rawkoon/api/db/kysely`), Valkey (Redis-compatible) for cache + BullMQ. Both come from `docker-compose.yml`, which contains **only** `db` and `valkey` — the API and web run on the host in dev.

```bash
bun run db:migrate:new add_something   # empty apps/api/migrations/<timestamp>_add_something/migration.sql
bun run db:migrate                     # apply pending migrations (src/db/migrate.ts)
bun run db:types                       # regenerate src/db/types.ts from the migrated database; CI checks it
```

The `db:*` scripts read the **root** `.env`, so a missing root `.env` is the usual cause of "DATABASE_URL is not set". In production `entrypoint.sh` waits for the database, dumps it when migrations are pending, then runs `src/db/migrate.ts`. Each migration is one transaction; a failed one stops the start and is retried on the next. A database with tables but no record is taken as `0_init`. Applied migrations are recorded in `_prisma_migrations`, a name kept so older images still start.

Names: code uses camelCase tables and columns (`db.selectFrom("libraryMedia").select("tmdbId")`); `CamelCasePlugin` converts them, so never rename by hand. Raw `sql` text keeps the database's snake_case, and its rows come back in camelCase. Stored JSON is left alone. For nested rows use `jsonArrayFrom` / `jsonObjectFrom` from `db/nested.ts`, built from `eb`. Type rows from the query or with `Selectable<Table>`, not by hand.

Query rules: `touch(db, table)` for updates on tables with `updatedAt`, `jsonb()` for written JSON, `chunks()` for bulk inserts, `equals(value)` as the operator when the value may be null, the same `trx` for everything in a transaction, and `isUniqueViolation` & co. (`db/errors.ts`) caught outside it. API tests fake the database with `fakeTables` (`test/mocks/kysely.ts`).

## Conventions and gotchas

- **Route composition, not a router file.** Each `src/routes/<domain>/index.ts` builds a Hono instance and is mounted at `/api/<domain>` via `app.route()` (see `routes/library/index.ts` — list/meta/grab/files/job split). `src/index.ts` only `.route()`s the domain routers; order matters, because rate-limit and auth middleware are wired in between them. The API moved off Elysia onto Hono (PR #119, 2026-09-10).
- **Auth is better-auth on Kysely.** `src/lib/auth.ts` owns the instance; `/api/auth/*` is delegated wholesale to its handler. Route protection comes from `src/middleware/auth.ts`: `requireUser` / `requireAdmin` resolve the session then re-fetch the `AppUser` row, 401/403 in `onBeforeHandle`. Passkeys and API keys are better-auth plugins. `user.is_admin` (snake_case, via `mapUser`) is the admin gate.
- **Errors are helpers, not exceptions.** `src/errors.ts` exports `badRequest`/`unauthorized`/`notFound`/… which return a `Response.json({ error }, { status })`. Return them; don't throw. The global `onError` in `index.ts` maps `NOT_FOUND`/`VALIDATION` and swallows everything else into a 500 with `{ error: "Internal server error" }` — so never rely on an error message reaching the client.
- **Workers run in-process.** `initWorkers()` + `setupScheduledJobs()` are called from `src/index.ts`; there is no separate worker container. Queues and job names are centralized in `services/queueService.ts` (`QUEUE_NAMES`, `SCHEDULED_JOB_NAMES`) and handlers live in `src/workers/`. Adding a scheduled job means touching both. Default job options: 3 attempts, exponential backoff.
- **Env is validated once by Zod.** `src/config.ts` (`loadConfig()`) is the only legitimate reader of process env for app settings. `SECRET_KEY`/`BETTER_AUTH_SECRET` must be ≥32 chars and must not be the `.env.example` placeholder — the server refuses to boot otherwise. `DATABASE_URL` is optional only under `NODE_ENV=test`.
- **`APP_VERSION` is a build arg, not a file read.** `services/versionService.ts` reads `process.env.APP_VERSION` (baked by CI from the git tag) and falls back to `0.0.0-dev+<boot ts>` so each restart busts the service-worker cache. Only non-`0.0.0-dev` versions trigger "App updated" notifications.
- **The generated route tree is gitignored.** `apps/web/src/routeTree.gen.ts` is produced by the TanStack router plugin; CI runs `bunx @tanstack/router-cli generate` before lint/typecheck/test, and `apps/web` has a `postinstall` that generates it, so a fresh `bun install` yields a compilable tree. If it ever goes missing, run `bun run dev:web` once or regenerate manually.
- **TS config is strict and unforgiving** — `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns` are on. Typechecking is `tsc --noEmit` (TypeScript 7); the `tsgo` native-preview binary was folded into `tsc` at GA, so one typechecker, one CI gate.
- **Biome covers all three apps** (`apps/web`, `apps/api`, `apps/shared`) for lint and format; prettier is gone. One `bun run formatCheck` / `bun run lint` checks the whole workspace.
- **Shared types are the contract.** API responses are typed from `@rawkoon/shared/types`; change the type there, not in one side only. Web query keys are centralized in `apps/web/src/lib/queryKeys.ts`.
- **Tests are colocated** (`*.test.ts` next to the code) plus `apps/api/test/`. API tests mock `@rawkoon/api/db/kysely`; a real `DATABASE_URL` in the env switches some suites to integration mode.
- **Path aliases:** API code imports itself as `@rawkoon/api/<path>` (package `exports` maps `./*` → `./src/*.ts`), not by relative path. Follow that.
- **Comments say why, in one line.** Write a comment only where the reason isn't obvious from the code, and keep it to a single short sentence. Let names and types carry the rest.

## Deployment

Two lanes. **Edge:** every push to `main` that passes CI publishes `ghcr.io/samuelloranger/rawkoon:edge` (as `vX.Y.Z+1-main.N`) and redeploys production, which tracks `:edge`; a push that changes `apps/ios` also uploads to TestFlight under the last release's version (only a release bumps it). So merging to `main` ships. **Release:** a published GitHub release builds `vX.Y.Z` into `:latest`, `:X.Y.Z` and `:edge`, uploads to TestFlight, and triggers docs + screenshot jobs. A fix needs a merge, not a release; release to collect what landed. See `.claude/skills/deploying-rawkoon/SKILL.md` for the full procedure, and `docs/deployment.md` for self-host, backup, and restore instructions.
