import type { LibraryHealthIssue } from "@rawkoon/shared";
import { sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import { jsonb } from "@rawkoon/api/db/rows";
import { libraryHealthIssueKey } from "@rawkoon/api/services/libraryIntegrity/libraryHealthIgnoreFilter";
import { hashPassword } from "@rawkoon/api/utils/password";
import { assertE2eDatabase } from "./boot";
import type { Context } from "./context";
import { request } from "./httpClient";

export const ADMIN = { email: "admin@e2e.test", password: "Password123!" };
export const USER = { email: "user@e2e.test", password: "Password123!" };

// Extract the `better-auth.session_token=<value>` pair from a Set-Cookie header
// so it can be replayed as a Cookie request header over HTTP.
function extractSessionCookie(setCookie: string | null): string {
  if (!setCookie) throw new Error("no set-cookie header from sign-in");
  const m = setCookie.match(/better-auth\.session_token=[^;]+/);
  if (!m) throw new Error(`no session token in set-cookie: ${setCookie}`);
  return m[0];
}

async function truncateAll(): Promise<void> {
  const { rows } = await sql<{
    tablename: string;
  }>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`.execute(
    db,
  );
  if (rows.length === 0) return;
  const list = sql.join(rows.map((r) => sql.id(r.tablename)));
  await sql`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`.execute(db);
}

async function createUser(
  email: string,
  password: string,
  isAdmin: boolean,
): Promise<string> {
  const pwdHash = await hashPassword(password);
  const userId = crypto.randomUUID();
  await db
    .insertInto("users")
    .values({
      id: userId,
      email,
      name: email,
      email_verified: true,
      password_hash: pwdHash,
      first_name: "E2E",
      last_name: isAdmin ? "Admin" : "User",
      is_admin: isAdmin,
      created_at: new Date(),
      updated_at: new Date(),
    })
    .execute();
  await db
    .insertInto("ba_accounts")
    .values({
      id: crypto.randomUUID(),
      // better-auth keys the credential account by the user id, not the email.
      account_id: userId,
      provider_id: "credential",
      user_id: userId,
      password: pwdHash,
      created_at: new Date(),
      updated_at: new Date(),
    })
    .execute();
  return userId;
}

// Cookies are minted through the dispatch client (the better-auth sign-in route
// tolerates the model-vs-mapped-table schema check that the direct api throws on).
export async function acquireCookies(ctx: Context): Promise<void> {
  ctx.cookies.admin = await signIn(ADMIN.email, ADMIN.password);
  ctx.cookies.user = await signIn(USER.email, USER.password);
}

async function signIn(email: string, password: string): Promise<string> {
  const res = await request("POST", "/api/auth/sign-in/email", {
    body: { email, password },
  });
  if (res.status !== 200) {
    throw new Error(`sign-in failed for ${email}: ${res.status} ${res.text}`);
  }
  return extractSessionCookie(res.headers.get("set-cookie"));
}

// Minimal library dataset seeded inline (the baseline script races its own author
// upserts under concurrency, so we control the rows directly). One movie, one show
// + episode, one author + book + ebook edition — enough for :id-bearing fixtures.
async function seedLibrary(ctx: Context): Promise<void> {
  const movie = await db
    .insertInto("library_media")
    .values({
      tmdb_id: 990_000_001,
      type: "movie",
      title: "E2E Movie",
      updated_at: new Date(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const show = await db
    .insertInto("library_media")
    .values({
      tmdb_id: 990_000_002,
      type: "show",
      title: "E2E Show",
      updated_at: new Date(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const episode = await db
    .insertInto("library_episodes")
    .values({ media_id: show.id, season: 1, episode: 1 })
    .returning("id")
    .executeTakeFirstOrThrow();
  // French titles whose A-Z order is the reverse of the English one, so a
  // localized-sort assertion can actually fail.
  await db
    .insertInto("library_media_titles")
    .values([
      {
        media_id: movie.id,
        language: "en",
        title: "E2E Movie",
        sort_title: "E2E Movie",
        updated_at: new Date(),
      },
      {
        media_id: movie.id,
        language: "fr",
        title: "Zoulou E2E",
        sort_title: "Zoulou E2E",
        updated_at: new Date(),
      },
      {
        media_id: show.id,
        language: "en",
        title: "E2E Show",
        sort_title: "E2E Show",
        updated_at: new Date(),
      },
      {
        media_id: show.id,
        language: "fr",
        title: "Le Amaranthe E2E",
        sort_title: "Amaranthe E2E",
        updated_at: new Date(),
      },
    ])
    .execute();
  const author = await db
    .insertInto("authors")
    .values({
      google_author_name: "E2E Author",
      sort_name: "E2E Author",
      updated_at: new Date(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const book = await db
    .insertInto("library_books")
    .values({
      google_volume_id: "e2e-vol-1",
      title: "E2E Book",
      authors: ["E2E Author"],
      updated_at: new Date(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const edition = await db
    .insertInto("book_editions")
    .values({ book_id: book.id, kind: "ebook", updated_at: new Date() })
    .returning("id")
    .executeTakeFirstOrThrow();
  // A finished health run with one issue, so the ignore routes have something to ignore.
  const healthIssue: LibraryHealthIssue = {
    kind: "episode_duration_mismatch",
    media_id: show.id,
    episode_id: episode.id,
    title: "E2E Show",
    detail: "E2E episode runtime differs from TMDB",
  };
  await db
    .insertInto("library_health_log")
    .values({
      status: "success",
      trigger: "manual",
      completed_at: new Date(),
      duration_ms: 1,
      summary: jsonb({ total_issues: 1, episode_duration_mismatches: 1 }),
      issues: jsonb([healthIssue]),
    })
    .execute();
  ctx.set("libraryMediaId", String(movie.id));
  ctx.set("libraryShowId", String(show.id));
  ctx.set("libraryEpisodeId", String(episode.id));
  ctx.set("healthIssueKey", libraryHealthIssueKey(healthIssue));
  ctx.set("authorId", String(author.id));
  ctx.set("bookId", String(book.id));
  ctx.set("editionId", String(edition.id));
}

async function insertIntegration(
  type: string,
  config: Record<string, string>,
): Promise<string> {
  await db
    .insertInto("integrations")
    .values({
      type,
      enabled: true,
      config: jsonb(config),
      created_at: new Date(),
      updated_at: new Date(),
    })
    .execute();
  return type;
}

async function seedExtras(ctx: Context, adminId: string): Promise<void> {
  // Integrations point at sentinel hosts the fetch shim recognises.
  const dc = await insertIntegration("qbittorrent", {
    website_url: "http://mock-qbittorrent.local",
    username: "u",
    password: "p",
  });
  const indexer = await insertIntegration("prowlarr", {
    website_url: "http://mock-prowlarr.local",
    api_key: "k",
  });
  await insertIntegration("tmdb", { api_key: "mock-tmdb-key" });
  await insertIntegration("jellyfin", {
    website_url: "http://mock-jellyfin.local",
    api_key: "k",
  });
  const qp = await db
    .insertInto("quality_profiles")
    .values({
      name: "E2E Profile",
      preferred_sources: ["bluray", "web"],
      preferred_codecs: ["h265"],
      updated_at: new Date(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const cf = await db
    .insertInto("custom_formats")
    .values({
      name: "E2E Format",
      conditions: jsonb([{ type: "release_title", pattern: "REMUX" }]),
      updated_at: new Date(),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const req = await db
    .insertInto("media_requests")
    .values({
      type: "movie",
      title: "E2E Requested Movie",
      tmdb_id: 999000001,
      requested_by_id: adminId,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  ctx.set("integrationDownloadClientType", dc);
  ctx.set("integrationIndexerType", indexer);
  ctx.set("qualityProfileId", String(qp.id));
  ctx.set("customFormatId", String(cf.id));
  ctx.set("requestId", String(req.id));
}

export async function resetAndSeed(ctx: Context): Promise<void> {
  assertE2eDatabase(process.env.DATABASE_URL ?? "");
  await truncateAll();
  const adminId = await createUser(ADMIN.email, ADMIN.password, true);
  await createUser(USER.email, USER.password, false);
  await seedLibrary(ctx);
  await seedExtras(ctx, adminId);
  // Cookies are acquired separately via acquireCookies() once the server is up.
}
