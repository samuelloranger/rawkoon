# Contributing

## Local environment

Requirements: Bun 1.4 or newer and Docker with Docker Compose.

    git clone https://github.com/samuelloranger/rawkoon.git
    cd rawkoon
    make install
    cp .env.example .env
    make dev-services
    make dev-api
    make dev-web

Run the last three commands in separate terminals. Set the secrets in
<code>.env</code>, and use the "Host dev" values in <code>.env.example</code>
for the database, Valkey and <code>NODE_ENV</code>, since the services run in
Docker but the API runs on your machine.

On first run, open <code>http://localhost:5173</code> and create the first
account; it becomes the administrator. Then add a TMDB API key under
**Settings → Connections** so search and discovery work.

## Before opening a pull request

Create a branch from <code>main</code>, make the change, then run:

    make typecheck
    make lint
    make test

CI also checks formatting. Keep pull requests focused and explain any visible
behavior change.

## Rollup trigger integration test

The library rollup triggers only prove themselves against a real Postgres, so
<code>apps/api/test/libraryRollupConcurrency.test.ts</code> skips unless
<code>DATABASE_URL</code> is set. CI sets it on the API tests step against the
migrated database, so the suite runs there; locally, run it on demand against a
disposable Postgres 17:

    docker run --rm -d --name rawkoon-rollup-test \
      -e POSTGRES_USER=rawkoon -e POSTGRES_PASSWORD=e2e \
      -e POSTGRES_DB=rawkoon_rollup_test -p 127.0.0.1:55432:5432 postgres:17
    until docker exec rawkoon-rollup-test pg_isready -U rawkoon -d rawkoon_rollup_test; do sleep 1; done
    cd apps/api
    export DATABASE_URL=postgresql://rawkoon:e2e@localhost:55432/rawkoon_rollup_test
    bun src/db/migrate.ts
    bun run test:rollup-concurrency
    cd ../.. && docker rm -f rawkoon-rollup-test

## Conventions

- Components use PascalCase; hooks use a camelCase name beginning with
  <code>use</code>.
- API route plugins use camelCase names ending in <code>Routes</code>.
- API responses use snake_case and URLs use kebab-case.
- Web imports use <code>@/</code>; API imports use <code>@rawkoon/api/...</code>;
  cross-application imports use the <code>@rawkoon/shared</code> package boundary.
- Put types, pure utilities, and shared constants in <code>apps/shared</code>
  only when both API and web consume them. Query hooks and query keys remain in
  <code>apps/web</code>.

## Database changes

Migrations are plain SQL files. Create one, write it, apply it, then regenerate
the types the queries are checked against:

    make migrate-new NAME=add_something
    # edit apps/api/migrations/<timestamp>_add_something/migration.sql
    make migrate
    make db-types

Each file runs in one transaction. Never edit a migration that has shipped; add
a new one. CI fails when <code>apps/api/src/db/types.ts</code> does not match the
migrated database.

## Documentation

The documentation site uses VitePress:

    bun run docs:dev
    bun run docs:build

Keep documentation task-oriented. Avoid source-file inventories and duplicate
guides; explain stable product and contributor behavior, then link to the code
when an implementation detail genuinely matters.
