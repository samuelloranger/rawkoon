import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fakeTables } from "./mocks/kysely";

const { db } = fakeTables({
  "select download_history": () => ({ n: 0 }),
  "update media_files": (q) => ({ id: q.where.id }),
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

// The real file system, plus injected rename failures and slow existence checks.
const realFs = { ...(await import("node:fs/promises")) };
const failRenames = new Set<string>();
let probeDelayMs = 0;
const slow =
  <A extends unknown[], R>(probe: (...args: A) => Promise<R>) =>
  (...args: A) =>
    probe(...args).finally(() => Bun.sleep(probeDelayMs));
mock.module("node:fs/promises", () => ({
  ...realFs,
  stat: slow(realFs.stat),
  lstat: slow(realFs.lstat),
  rename: (from: string, to: string) =>
    failRenames.has(basename(from))
      ? Promise.reject(Object.assign(new Error("EACCES"), { code: "EACCES" }))
      : realFs.rename(from, to),
}));

const { renameFilesToTemplate } = await import(
  "../src/services/library/rescanRename"
);

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "rawkoon-sidecars-"));
  failRenames.clear();
  probeDelayMs = 0;
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Each file holds its original name, so a move or overwrite is visible. */
async function seed(...names: string[]): Promise<void> {
  await Promise.all(names.map((name) => writeFile(join(dir, name), name)));
}

const list = async () => (await readdir(dir)).sort();

function rename(fileNames = ["film.mkv"], title = "Film") {
  return renameFilesToTemplate({
    media: { type: "movie", title, year: 1999 },
    mediaSettings: {
      fileOperation: "hardlink",
      movieTemplate: "{title} ({year})",
    },
    mediaId: 1,
    files: fileNames.map((fileName, i) => ({
      id: i + 1,
      fileName,
      filePath: join(dir, fileName),
      resolution: null,
      source: null,
      videoCodec: null,
    })),
    toDeleteIds: [],
    freshMeta: new Map(),
  });
}

describe("rescan rename: subtitle sidecars", () => {
  it("moves subtitles that carry the video's stem", async () => {
    await seed(
      "film.mkv",
      "film.srt",
      "film.en.SRT",
      "film.fr.forced.srt",
      "film.pt-BR.sdh.ass",
      "film.english.vtt",
      "film.idx",
      "film.sub",
      "film.nb.srt",
      "film.nob.srt",
      "film.et.srt",
      "film.sl.srt",
      "film.lt.srt",
      "film.lv.srt",
      "film.fa.srt",
      "film.is.srt",
      "film.en.2.srt",
      "film.en-forced.srt",
      "film.pt-BR-forced.srt",
      "film_en.srt",
      "film-en.srt",
      "film_en_forced.srt",
    );

    expect(await rename()).toBe(1);

    expect(await list()).toEqual(
      [
        "Film (1999).mkv",
        "Film (1999).srt",
        "Film (1999).en.SRT",
        "Film (1999).fr.forced.srt",
        "Film (1999).pt-BR.sdh.ass",
        "Film (1999).english.vtt",
        "Film (1999).idx",
        "Film (1999).sub",
        "Film (1999).nb.srt",
        "Film (1999).nob.srt",
        "Film (1999).et.srt",
        "Film (1999).sl.srt",
        "Film (1999).lt.srt",
        "Film (1999).lv.srt",
        "Film (1999).fa.srt",
        "Film (1999).is.srt",
        "Film (1999).en.2.srt",
        "Film (1999).en-forced.srt",
        "Film (1999).pt-BR-forced.srt",
        "Film (1999)_en.srt",
        "Film (1999)-en.srt",
        "Film (1999)_en_forced.srt",
      ].sort(),
    );
  });

  it("moves subtitles when only the letter case changes", async () => {
    await seed("film (1999).mkv", "film (1999).en.srt");

    await rename(["film (1999).mkv"]);

    expect(await list()).toEqual(["Film (1999).en.srt", "Film (1999).mkv"]);
  });

  it("leaves files that are not this video's subtitles", async () => {
    const others = [
      "film Part 2.mkv",
      "film Part 2.srt",
      "film.Part.2.srt",
      "film.in.the.end.srt",
      "film.2.srt",
      "film.2019.srt",
      "film-2.srt",
      "film_trailer.srt",
      "film-en-scene.srt",
      "film-trailer.srt",
      "filmed.srt",
      "FILM.srt",
      "film.nfo",
      "film.jpg",
    ];
    await seed("film.mkv", ...others);
    await mkdir(join(dir, "film.en.srt"));

    await rename();

    expect(await list()).toEqual(
      ["Film (1999).mkv", "film.en.srt", ...others].sort(),
    );
  });

  it("leaves subtitles another video in the folder could claim", async () => {
    await seed("film.mkv", "film.fr.mkv", "film.fr.srt", "film.en.srt");

    await rename();

    expect(await list()).toEqual(
      [
        "Film (1999).mkv",
        "Film (1999).en.srt",
        "film.fr.mkv",
        "film.fr.srt",
      ].sort(),
    );
  });

  it("leaves _ and - subtitles when another video is named that way", async () => {
    const others = ["film-it [1080p].mkv", "film-en.srt", "film_fr.srt"];
    await seed("film.mkv", "film.de.srt", ...others);

    await rename();

    expect(await list()).toEqual(
      ["Film (1999).mkv", "Film (1999).de.srt", ...others].sort(),
    );
  });

  it("leaves subtitles shared with a video of the same stem", async () => {
    await seed("film.mkv", "film.mp4", "film.srt");

    await rename();

    expect(await list()).toEqual(
      ["Film (1999).mkv", "film.mp4", "film.srt"].sort(),
    );
  });

  it("never overwrites, and keeps a VobSub pair together", async () => {
    await seed(
      "film.mkv",
      "film.srt",
      "film.idx",
      "film.sub",
      "Film (1999).srt",
      "Film (1999).sub",
    );

    await rename();

    expect(await list()).toEqual(
      [
        "Film (1999).mkv",
        "Film (1999).srt",
        "Film (1999).sub",
        "film.idx",
        "film.srt",
        "film.sub",
      ].sort(),
    );
    expect(await readFile(join(dir, "Film (1999).srt"), "utf8")).toBe(
      "Film (1999).srt",
    );
  });

  it("keeps the video rename when a subtitle cannot be moved", async () => {
    await seed("film.mkv", "film.en.srt", "film.srt");
    failRenames.add("film.en.srt");

    expect(await rename()).toBe(1);

    expect(await list()).toEqual(
      ["Film (1999).mkv", "Film (1999).srt", "film.en.srt"].sort(),
    );
  });

  // Whichever half is moved second, one of these fails after the other moved.
  it.each(["film.idx", "film.sub"])(
    "does not split a VobSub pair when %s cannot be moved",
    async (failing) => {
      await seed("film.mkv", "film.idx", "film.sub");
      failRenames.add(failing);

      await rename();

      expect(await list()).toEqual(
        ["Film (1999).mkv", "film.idx", "film.sub"].sort(),
      );
    },
  );

  it("moves a symlink itself and keeps its relative target", async () => {
    await seed("film.mkv", "film.idx");
    await mkdir(join(dir, "subs"));
    await seed("subs/en.srt", "subs/data.sub");
    await symlink("subs/en.srt", join(dir, "film.en.srt"));
    await symlink("subs/data.sub", join(dir, "film.sub"));

    await rename();

    expect(await list()).toEqual(
      [
        "Film (1999).mkv",
        "Film (1999).en.srt",
        "Film (1999).idx",
        "Film (1999).sub",
        "subs",
      ].sort(),
    );
    const moved = join(dir, "Film (1999).en.srt");
    expect(await readlink(moved)).toBe("subs/en.srt");
    expect(await readFile(moved, "utf8")).toBe("subs/en.srt");
  });

  it("leaves a link and the sibling subtitle it points to", async () => {
    await seed("film.mkv", "film.en.srt");
    await symlink("film.en.srt", join(dir, "film.srt"));

    await rename();

    expect(await list()).toEqual(
      ["Film (1999).mkv", "film.en.srt", "film.srt"].sort(),
    );
  });

  it.each([
    ["another video's subtitle", ["film.fr.mkv"], "film.fr.srt", "film.en.srt"],
    ["an unrelated subtitle", [], "film - Director.en.srt", "film.en.srt"],
    ["a link to half of a VobSub pair", [], "other.sub", "film.sub"],
  ])(
    "leaves a subtitle that %s links to",
    async (_case, videos, link, target) => {
      const pair = target.endsWith(".sub") ? ["film.idx"] : [];
      await seed("film.mkv", "film.de.srt", target, ...pair, ...videos);
      await symlink(target, join(dir, link));

      await rename();

      expect(await list()).toEqual(
        [
          "Film (1999).mkv",
          "Film (1999).de.srt",
          link,
          target,
          ...pair,
          ...videos,
        ].sort(),
      );
      expect(await readFile(join(dir, link), "utf8")).toBe(target);
    },
  );

  // Two library items can share a folder and render to the same name.
  it.each([
    ["mp4", "subtitle"],
    ["mkv", "video"],
  ])(
    "does not overwrite a %s neighbour's %s during concurrent rescans",
    async (ext) => {
      const names = ["a.mkv", "a.srt", `b.${ext}`, "b.srt"];
      await seed(...names);
      probeDelayMs = 20;

      await Promise.all([rename(["a.mkv"]), rename([`b.${ext}`])]);

      const contents = await Promise.all(
        (await list()).map((name) => readFile(join(dir, name), "utf8")),
      );
      expect(contents.sort()).toEqual(names);
    },
  );
});
