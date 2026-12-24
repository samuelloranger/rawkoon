import type { LibraryHealthIssue } from "@rawkoon/shared";
import { db } from "@rawkoon/api/db/client";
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
  // Table names cannot be bound as parameters, so the DO block builds the list in SQL.
  await db.execute(
    db.raw.sql`
DO $$
DECLARE names text;
BEGIN
  SELECT string_agg(format('%I', tablename), ', ') INTO names
  FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations';
  IF names IS NOT NULL THEN
    EXECUTE 'TRUNCATE TABLE ' || names || ' RESTART IDENTITY CASCADE';
  END IF;
END $$`
      .affectedCount()
      .build(),
  );
}

async function createUser(
  email: string,
  password: string,
  isAdmin: boolean,
): Promise<string> {
  const pwdHash = await hashPassword(password);
  const user = await db.orm.public.User.create({
    email,
    name: email,
    emailVerified: true,
    passwordHash: pwdHash,
    firstName: "E2E",
    lastName: isAdmin ? "Admin" : "User",
    isAdmin,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db.orm.public.BaAccount.create({
    id: crypto.randomUUID(),
    // better-auth keys the credential account by the user id, not the email.
    accountId: user.id,
    providerId: "credential",
    userId: user.id,
    password: pwdHash,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return user.id;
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
  const movie = await db.orm.public.LibraryMedia.create({
    tmdbId: 990_000_001,
    type: "movie",
    title: "E2E Movie",
  });
  const show = await db.orm.public.LibraryMedia.create({
    tmdbId: 990_000_002,
    type: "show",
    title: "E2E Show",
  });
  const episode = await db.orm.public.LibraryEpisode.create({
    mediaId: show.id,
    season: 1,
    episode: 1,
  });
  // French titles whose A-Z order is the reverse of the English one, so a
  // localized-sort assertion can actually fail.
  await db.orm.public.LibraryMediaTitle.createAndCount([
    {
      mediaId: movie.id,
      language: "en",
      title: "E2E Movie",
      sortTitle: "E2E Movie",
    },
    {
      mediaId: movie.id,
      language: "fr",
      title: "Zoulou E2E",
      sortTitle: "Zoulou E2E",
    },
    {
      mediaId: show.id,
      language: "en",
      title: "E2E Show",
      sortTitle: "E2E Show",
    },
    {
      mediaId: show.id,
      language: "fr",
      title: "Le Amaranthe E2E",
      sortTitle: "Amaranthe E2E",
    },
  ]);
  const author = await db.orm.public.Author.create({
    googleAuthorName: "E2E Author",
    sortName: "E2E Author",
  });
  const book = await db.orm.public.LibraryBook.create({
    googleVolumeId: "e2e-vol-1",
    title: "E2E Book",
    authors: ["E2E Author"],
  });
  const edition = await db.orm.public.BookEdition.create({
    bookId: book.id,
    kind: "ebook",
  });
  // A finished health run with one issue, so the ignore routes have something to ignore.
  const healthIssue: LibraryHealthIssue = {
    kind: "episode_duration_mismatch",
    media_id: show.id,
    episode_id: episode.id,
    title: "E2E Show",
    detail: "E2E episode runtime differs from TMDB",
  };
  await db.orm.public.LibraryHealthLog.create({
    status: "success",
    trigger: "manual",
    completedAt: new Date(),
    durationMs: 1,
    summary: { total_issues: 1, episode_duration_mismatches: 1 },
    issues: [{ ...healthIssue }],
  });
  ctx.set("libraryMediaId", String(movie.id));
  ctx.set("libraryShowId", String(show.id));
  ctx.set("libraryEpisodeId", String(episode.id));
  ctx.set("healthIssueKey", libraryHealthIssueKey(healthIssue));
  ctx.set("authorId", String(author.id));
  ctx.set("bookId", String(book.id));
  ctx.set("editionId", String(edition.id));
}

async function seedExtras(ctx: Context, adminId: string): Promise<void> {
  // Integrations point at sentinel hosts the fetch shim recognises.
  const dc = await db.orm.public.Integration.create({
    type: "qbittorrent",
    enabled: true,
    config: {
      website_url: "http://mock-qbittorrent.local",
      username: "u",
      password: "p",
    },
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const indexer = await db.orm.public.Integration.create({
    type: "prowlarr",
    enabled: true,
    config: { website_url: "http://mock-prowlarr.local", api_key: "k" },
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db.orm.public.Integration.create({
    type: "tmdb",
    enabled: true,
    config: { api_key: "mock-tmdb-key" },
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db.orm.public.Integration.create({
    type: "jellyfin",
    enabled: true,
    config: { website_url: "http://mock-jellyfin.local", api_key: "k" },
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const qp = await db.orm.public.QualityProfile.create({
    name: "E2E Profile",
    preferredSources: ["bluray", "web"],
    preferredCodecs: ["h265"],
    updatedAt: new Date(),
  });
  const cf = await db.orm.public.CustomFormat.create({
    name: "E2E Format",
    conditions: [{ type: "release_title", pattern: "REMUX" }],
    updatedAt: new Date(),
  });
  const req = await db.orm.public.MediaRequest.create({
    type: "movie",
    title: "E2E Requested Movie",
    tmdbId: 999000001,
    requestedById: adminId,
  });
  ctx.set("integrationDownloadClientType", dc.type);
  ctx.set("integrationIndexerType", indexer.type);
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
