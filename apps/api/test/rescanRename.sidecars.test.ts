import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeTables } from "./mocks/kysely";

const { db } = fakeTables({
  "select download_history": () => ({ n: 0 }),
  "update media_files": (q) => ({ id: q.where.id }),
});
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

const { renameFilesToTemplate } = await import(
  "../src/services/library/rescanRename"
);

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "rawkoon-sidecars-"));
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
    // The new video name fits in 255 bytes; the longest subtitle name does not.
    const title = "x".repeat(240);
    await seed("film.mkv", "film.fr.forced.srt", "film.srt");

    expect(await rename(["film.mkv"], title)).toBe(1);

    expect(await list()).toEqual(
      [
        `${title} (1999).mkv`,
        `${title} (1999).srt`,
        "film.fr.forced.srt",
      ].sort(),
    );
  });
});
