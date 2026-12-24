// biome-ignore-all lint/style/noExcessiveLinesPerFile: one self-contained check, deleted with the last Prisma query
// Runs main's Prisma code and this branch's Kysely code over the same random
// library and compares every answer and every row written.
//   DATABASE_URL=…_e2e SECRET_KEY=… bun parity/kysely.ts <main checkout> [rounds]
import { join, resolve } from "node:path";
import { ALL_RELEASE_NAMES } from "@rawkoon/shared/testing/releaseNameCorpus";

const [mainCheckout, roundsArg] = process.argv.slice(2);
const dbName = new URL(process.env.DATABASE_URL ?? "").pathname.slice(1);
if (!mainCheckout || !/_(e2e|test)$/.test(dbName))
  throw new Error("needs a main checkout and a database named *_e2e or *_test");

async function load(api: string) {
  const from = (path: string) => import(join(api, "src", path));
  const [cache, crypto, poll, list, library, exported, blocklist] =
    await Promise.all([
      from("services/integrationConfigCache"),
      from("services/crypto"),
      from("workers/pollIndexerRss"),
      from("services/library/libraryListQueries"),
      from("routes/library/libraryHelpers"),
      from("services/library/exportLibrary"),
      from("utils/medias/pickReleaseForGrab"),
    ]);
  return {
    invalidateCache: cache.invalidateIntegrationConfigCache as () => void,
    encrypt: crypto.encrypt as (s: string) => string,
    pollIndexerRss: poll.pollIndexerRss as () => Promise<unknown>,
    list: list.queryLibraryList as (p: object) => Promise<Listing>,
    random: list.queryRandomLibraryItems as (
      n: number,
      not: number[],
    ) => Promise<{ id: number }[]>,
    item: list.findLibraryItemById as (id: number) => Promise<unknown>,
    map: library.mapLibraryMedia as (
      row: unknown,
      language?: string,
      view?: object,
    ) => unknown,
    export: exported.buildLibraryExport as (
      page: number,
      limit: number,
    ) => Promise<{ items: { id: number }[] }>,
    blocklisted: blocklist.blocklistedTitles as (
      t: string[],
    ) => Promise<Set<string>>,
  };
}
type Listing = { rows: { id: number }[]; mapTitleLanguage?: string } & Record<
  string,
  unknown
>;

const old = await load(join(resolve(mainCheckout), "apps/api"));
const now = await load(resolve(import.meta.dir, ".."));
const { prisma } = (await import(
  join(resolve(mainCheckout), "apps/api/src/db/index")
)) as typeof import("../src/db");

let seed = 1;
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const int = (n: number) => Math.floor(rand() * n);
const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)] as T;
const chance = (p: number) => rand() < p;
const sample = <T>(xs: readonly T[], n: number) =>
  [...xs].sort(() => rand() - 0.5).slice(0, n);
const HOUR = 3_600_000;
const daysFromNow = (d: number) => new Date(Date.now() + d * 24 * HOUR);
const dateOnly = (d: Date) => new Date(d.toISOString().slice(0, 10));

const WORDS =
  "Long Voyage Night River Échos Été Glass Harbour Signal Winter Dr Third Echo 1985 Paper Moon Station Ça Zero Northern Light".split(
    " ",
  );
const title = () =>
  Array.from({ length: 2 + int(3) }, () => pick(WORDS)).join(" ");
const pad = (n: number) => String(n).padStart(2, "0");

let feed: Record<string, unknown>[] = [];
const jackett = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(req) {
    const slug = new URL(req.url).pathname.split("/")[4];
    if (slug === "broken") return new Response("nope", { status: 500 });
    return Response.json({ Results: feed.filter((r) => r.Tracker === slug) });
  },
});

async function seedRound() {
  await prisma.$executeRawUnsafe(
    "TRUNCATE library_media, quality_profiles, custom_formats, grab_blocklist, pending_releases, integrations, download_history RESTART IDENTITY CASCADE",
  );
  old.invalidateCache();
  now.invalidateCache();
  await prisma.integration.create({
    data: {
      type: "jackett",
      enabled: true,
      config: {
        website_url: `${jackett.url.origin}/`,
        api_key: old.encrypt("test-key"),
        rss_indexers: ["alpha", "broken", "beta"],
      },
    },
  });
  await prisma.mediaSettings.upsert({
    where: { id: 1 },
    update: { activeIndexerManager: "jackett" },
    create: { id: 1, activeIndexerManager: "jackett" },
  });
  const formats = await Promise.all(
    [
      [{ type: "title_regex", operator: "matches", value: "(?<!no)remux" }],
      [{ type: "size_range", operator: "between", value: [1, 6] }],
      [{ type: "seeders", operator: "lt", value: 5 }],
    ].map((conditions, i) =>
      prisma.customFormat.create({ data: { name: `f${i}`, conditions } }),
    ),
  );
  const profiles = [];
  for (let i = 0; i < 6; i++) {
    profiles.push(
      await prisma.qualityProfile.create({
        data: {
          name: `p${i}`,
          minResolution: pick([480, 720, 1080]),
          cutoffResolution: pick([null, 1080, 2160]),
          preferredSources: sample(
            ["REMUX", "BluRay", "WEB-DL", "WEBRip", "HDTV"],
            int(5),
          ),
          preferredCodecs: sample(["x265", "x264", "AV1"], int(3)),
          preferredLanguages: chance(0.4)
            ? sample(["VFF", "VFQ", "fr", "en"], 2)
            : [],
          prioritizedTrackers: sample(["alpha", "beta"], int(3)),
          preferTrackerOverQuality: chance(0.3),
          maxSizeGb: chance(0.3) ? 15 : null,
          requireHdr: chance(0.1),
          preferHdr: chance(0.5),
          minSeeders: pick([0, 0, 3]),
          grabDelayMinutes: pick([0, 0, 60, 600]),
          bypassDelayIfCutoffMet: chance(0.5),
          customFormats: {
            create: sample(formats, int(3)).map((f) => ({
              customFormatId: f.id,
              score: int(200) - 100,
              required: chance(0.1),
              forbidden: chance(0.1),
            })),
          },
        },
      }),
    );
  }

  const names: string[] = [];
  const used = new Set<string>();
  const fresh = () => {
    for (;;) {
      const t = title();
      if (!used.has(t)) {
        used.add(t);
        return t;
      }
    }
  };
  const quality = () =>
    [
      pick(["2160p", "1080p", "1080p", "720p", "480p", ""]),
      pick(["", "MULTi", "VFF", "FRENCH", "PROPER", "HDR", "Sample"]),
      pick([
        "BluRay",
        "REMUX",
        "WEB-DL",
        "WEBRip",
        "HDTV",
        "HDCAM",
        "TS",
        "WEB",
      ]),
      pick(["x264", "x265", "AV1"]),
    ]
      .filter(Boolean)
      .join(".");
  const spell = (t: string) =>
    (chance(0.3)
      ? t.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      : t
    ).replaceAll(" ", pick([".", " ", "_"]));
  const profileId = () => (chance(0.1) ? null : pick(profiles).id);
  const titles = () => {
    const t = fresh();
    return {
      title: t,
      searchTitle: chance(0.3) ? fresh() : null,
      originalTitle: chance(0.3) ? fresh() : null,
      qualityProfileId: profileId(),
      monitored: !chance(0.1),
    };
  };
  const spoken = (m: {
    title: string;
    searchTitle: string | null;
    originalTitle: string | null;
  }) => pick([m.title, m.searchTitle ?? m.title, m.originalTitle ?? m.title]);

  for (let i = 0; i < 60; i++) {
    const m = await prisma.libraryMedia.create({
      data: {
        ...titles(),
        tmdbId: i + 1,
        type: "movie",
        year: chance(0.1) ? null : 1990 + int(35),
        status: chance(0.1) ? "downloaded" : "wanted",
        digitalReleaseDate: chance(0.05)
          ? null
          : daysFromNow(pick([-400, -1, 0, 10, 29, 45])),
      },
    });
    for (let n = int(6); n > 0; n--)
      names.push(
        `${spell(spoken(m))}.${chance(0.1) ? 1980 : (m.year ?? 2000)}.${quality()}-GRP${n}`,
      );
  }
  for (let i = 0; i < 25; i++) {
    const m = await prisma.libraryMedia.create({
      data: { ...titles(), tmdbId: i + 1, type: "show", status: "wanted" },
    });
    for (let s = 1; s <= 1 + int(3); s++) {
      const clean = chance(0.5);
      for (let e = 1; e <= 4; e++)
        await prisma.libraryEpisode.create({
          data: {
            mediaId: m.id,
            season: s,
            episode: e,
            airDate: clean
              ? dateOnly(daysFromNow(-30))
              : pick([
                  null,
                  dateOnly(daysFromNow(-3)),
                  dateOnly(new Date()),
                  dateOnly(daysFromNow(5)),
                ]),
            status: clean || chance(0.8) ? "wanted" : "downloaded",
            monitored: clean ? !chance(0.1) : chance(0.8),
          },
        });
      for (let n = int(8); n > 0; n--)
        names.push(
          `${spell(spoken(m))}${chance(0.1) ? ".2019" : ""}.S${pad(s)}${chance(0.25) ? "" : `E${pad(1 + int(4))}`}.${quality()}-GRP${n}`,
        );
    }
  }
  names.push(...sample(ALL_RELEASE_NAMES, 60).map((c) => c.name));
  feed = sample(names, names.length).map((Title, i) => ({
    Title,
    Guid: `guid-${i}`,
    Tracker: pick(["alpha", "beta"]),
    // Not resolvable, so the TypeScript side can never fetch a torrent.
    ...(chance(0.95) ? { Link: `http://release.invalid/${i}` } : {}),
    Size: chance(0.1) ? null : int(40e9),
    Seeders: chance(0.1) ? null : int(20),
    DownloadVolumeFactor: pick([0, 1, 1]),
    ...(chance(0.9)
      ? {
          PublishDate: new Date(
            Date.now() - int(20 * HOUR) + HOUR,
          ).toISOString(),
        }
      : {}),
  }));
  await seedDetails();
  await prisma.grabBlocklist.createMany({
    data: sample(names, 25).map((n) => ({
      releaseTitle: chance(0.5) ? n.toUpperCase() : n,
    })),
  });
}

async function seedDetails() {
  const media = await prisma.libraryMedia.findMany({
    include: { episodes: true },
  });
  for (const m of media) {
    const at = () => new Date(Date.now() - int(400 * 24 * HOUR));
    await prisma.libraryMedia.update({
      where: { id: m.id },
      data: {
        addedAt: chance(0.2) ? new Date("2025-07-01T03:30:00.120Z") : at(),
        tmdbStatus: pick([
          null,
          "Returning Series",
          "Ended",
          "Canceled",
          "In Production",
          "Planned",
        ]),
        overview: chance(0.5) ? '50%_off \u2014 "quoted"' : null,
        overrides: pick([
          undefined,
          {},
          { title: `Aa ${m.title}`, sort_title: "zz", year: 1900 },
          { overview: "mine", poster_url: "/p" },
        ]),
        lastSearchOutcome: chance(0.3) ? "no_results" : null,
      },
    });
    for (const language of ["en", "fr"])
      if (chance(0.6)) {
        const t = language === "en" ? m.title : `Le ${title()}`;
        await prisma.libraryMediaTitle.create({
          data: {
            mediaId: m.id,
            language,
            title: t,
            sortTitle: t.replace(/^Le /, ""),
          },
        });
      }
    const file = (episodeId: number | null) => ({
      mediaId: m.id,
      episodeId,
      filePath: `/x/${m.id}/${episodeId}/${rand()}`,
      fileName: "x.mkv",
      sizeBytes: chance(0.1) ? 9007199254740993n : BigInt(int(50e9)),
      durationSecs: pick([null, 5400]),
      frameRate: pick([null, 23.976]),
      resolution: pick([null, 720, 1080, 2160]),
      videoCodec: pick([null, "HEVC"]),
      hdrFormat: pick([null, "HDR10"]),
      languageTags: sample(["VFF", "EN", "VFQ"], int(3)),
      audioTracks: chance(0.5)
        ? [{ language: "fre", size_bytes: 1, snake_key: null }]
        : [],
    });
    // Wanted items keep no file, or the poll would have nothing to do.
    if (m.status !== "wanted")
      for (let n = 1 + int(3); n > 0; n--)
        await prisma.mediaFile.create({ data: file(null) });
    for (const e of m.episodes)
      if (e.status !== "wanted")
        await prisma.mediaFile.create({ data: file(e.id) });
    for (let n = int(4); n > 0; n--)
      await prisma.downloadHistory.create({
        data: {
          mediaId: m.id,
          releaseTitle: `r${n}`,
          grabbedAt: at(),
          ...pick([
            { completedAt: at(), failed: false },
            { completedAt: at(), failed: true },
            { failed: true },
          ]),
          episodeId: m.episodes.length ? pick(m.episodes).id : null,
        },
      });
  }
}

let checks = 0;
const totals: Record<string, number> = {};
let different = 0;
const text = (v: unknown) =>
  JSON.stringify(v, (_, x) => (typeof x === "bigint" ? `${x}n` : x));
function same(what: string, a: unknown, b: unknown) {
  checks++;
  totals[what] = (totals[what] ?? 0) + 1;
  const [x, y] = [text(a), text(b)];
  if (x === y) return;
  if (different++ < 8) {
    const at = [...x].findIndex((c, i) => c !== y[i]);
    console.log(
      `DIFFERENT ${what}\n  prisma: …${x.slice(Math.max(0, at - 60), at + 80)}\n  kysely: …${y.slice(Math.max(0, at - 60), at + 80)}`,
    );
  }
}

async function comparePoll() {
  const held = async () =>
    (
      await prisma.pendingRelease.findMany({
        orderBy: [{ targetKey: "asc" }, { releaseGuid: "asc" }],
      })
    ).map(({ id: _id, createdAt: _c, grabAfter, publishedAt, ...r }) => ({
      ...r,
      publishedAt:
        publishedAt && Date.now() - publishedAt.getTime() > 60_000
          ? publishedAt
          : "now",
      grabAfter: Math.round((grabAfter.getTime() / HOUR) * 6),
    }));
  const run = async (side: typeof old) => {
    const lines: string[] = [];
    const { log, warn, error } = console;
    console.log =
      console.warn =
      console.error =
        (...a: unknown[]) => {
          const s = String(a[0]);
          if (s.startsWith("[pollIndexerRss]"))
            lines.push(
              s.replace(
                /until (\S+)/,
                (_, t) => `until ${Math.round((Date.parse(t) / HOUR) * 6)}`,
              ),
            );
        };
    try {
      const stats = await side.pollIndexerRss();
      return { stats, lines: lines.sort(), held: await held() };
    } finally {
      Object.assign(console, { log, warn, error });
    }
  };
  // The second pass sees what the first one held.
  for (let pass = 0; pass < 2; pass++) {
    const before = await prisma.pendingRelease.findMany();
    const a = await run(old);
    await prisma.pendingRelease.deleteMany();
    await prisma.pendingRelease.createMany({ data: before as never });
    const b = await run(now);
    same("poll: result", a.stats, b.stats);
    for (let i = 0; i < Math.max(a.lines.length, b.lines.length); i++) {
      const kind =
        /\] (Match|Holding|No qualifying)/.exec(a.lines[i] ?? "")?.[1] ??
        "other";
      same(`poll: ${kind}`, a.lines[i], b.lines[i]);
    }
    same("poll: held rows", a.held, b.held);
  }
}

async function compareLibrary() {
  const sorts = [
    "added_at",
    "last_grabbed_at",
    "title",
    "year",
    "status",
    "digital_release_date",
    "file_size",
    undefined,
  ];
  const requests = Array.from({ length: 150 }, () => ({
    titleLanguage: pick(["en", "fr"]),
    ...(chance(0.3) ? { type: pick(["movie", "show"]) } : {}),
    ...(chance(0.2) ? { status: pick(["wanted", "downloaded"]) } : {}),
    ...(chance(0.2)
      ? { airing: pick(["returning", "in_production", "planned", "ended"]) }
      : {}),
    ...(chance(0.3)
      ? { q: pick(["o", "Le", "écho", "%", "_", "NIGHT", "'"]) }
      : {}),
    ...(chance(0.2) ? { language: pick(["VFF", "EN", "XX"]) } : {}),
    ...(chance(0.8) ? { page: 1 + int(3), limit: pick([5, 20, 60]) } : {}),
    sort_by: pick(sorts),
    sort_dir: pick(["asc", "desc"]),
  }));
  for (const request of requests) {
    const answer = async (side: typeof old) => {
      const { rows, ...rest } = await side.list(request);
      return {
        ...rest,
        items: rows.map((r) =>
          side.map(r, rest.mapTitleLanguage, { isAdmin: true }),
        ),
      };
    };
    const [a, b] = await Promise.all([answer(old), answer(now)]);
    const { items: before, ...restBefore } = a;
    const { items: after, ...restAfter } = b;
    if (request.titleLanguage === "fr" && "q" in request && !request.page) {
      // main searches only English titles here but counts both, so its list can
      // be short. The new list must hold all of main's and agree with the count.
      const ids = new Set(after.map((r) => (r as { id: number }).id));
      same("library: whole list, French search", restBefore, restAfter);
      same(
        "library: whole list, French search",
        [
          true,
          request.type
            ? after.length
            : Number(b.movie_count) + Number(b.show_count),
        ],
        [before.every((r) => ids.has((r as { id: number }).id)), after.length],
      );
      continue;
    }
    same(request.page ? "library: page" : "library: whole list", a, b);
  }
  const all = await prisma.libraryMedia.findMany({ select: { id: true } });
  for (const { id } of sample(all, 20))
    same(
      "library: item",
      old.map(await old.item(id), "fr"),
      now.map(await now.item(id), "fr"),
    );
  same(
    "library: missing item",
    (await old.item(0)) ?? null,
    (await now.item(0)) ?? null,
  );
  // Random order can't be equal, but asking for everything must give the same set.
  const ids = async (side: typeof old, n: number, not: number[]) =>
    (await side.random(n, not)).map((r) => r.id).sort((x, y) => x - y);
  same(
    "library: random",
    await ids(old, 500, [1, 2, 3]),
    await ids(now, 500, [1, 2, 3]),
  );
  for (const [page, limit] of [
    [1, 7],
    [2, 7],
    [1, 500],
    [99, 7],
  ] as const)
    same(
      "export: page",
      canonical(await old.export(page, limit)),
      canonical(await now.export(page, limit)),
    );
}
/** Key order means nothing to a client; array order does. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, x]) => [k, canonical(x)]),
    );
  return v;
}

for (let round = 1; round <= Number(roundsArg ?? 10); round++) {
  seed = (round + Number(process.env.SEED ?? 0)) * 7919;
  await seedRound();
  const titles = feed.flatMap((r) => [
    String(r.Title),
    String(r.Title).toLowerCase(),
  ]);
  same(
    "blocklist",
    [...(await old.blocklisted(titles))].sort(),
    [...(await now.blocklisted(titles))].sort(),
  );
  await compareLibrary();
  await comparePoll();
}
console.log(totals);
console.log(`${checks} comparisons, ${different} different`);
jackett.stop(true);
process.exit(different ? 1 : 0);
