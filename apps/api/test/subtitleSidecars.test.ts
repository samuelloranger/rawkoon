import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { importSubtitleSidecars } from "@rawkoon/api/services/library/importSidecars";
import { detachSubtitleSidecars } from "@rawkoon/api/services/library/renameSidecars";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "rawkoon-subtitle-sidecars-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Each file holds its name, so a move, copy or overwrite is visible. */
async function seed(files: Record<string, string>): Promise<void> {
  await Promise.all(
    Object.entries(files).map(async ([relative, content]) => {
      const path = join(root, relative);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    }),
  );
}

const list = async (relative = ".") =>
  (await readdir(join(root, relative))).sort();

describe("importSubtitleSidecars", () => {
  it("imports a single video's sidecars under the destination stem", async () => {
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    await seed({
      "dl/Movie.2020.1080p.WEB-DL.mkv": "video",
      "dl/Movie.2020.1080p.WEB-DL.en.srt": "en",
      "dl/Movie.2020.1080p.WEB-DL.fr.forced.srt": "fr",
      "dl/Movie.2020.1080p.WEB-DL.idx": "idx",
      "dl/Movie.2020.1080p.WEB-DL.sub": "sub",
    });
    await seed({ "lib/Movie (2020).mkv": "video" });

    await importSubtitleSidecars({
      sourceVideo: join(dl, "Movie.2020.1080p.WEB-DL.mkv"),
      destinationVideo: join(lib, "Movie (2020).mkv"),
      operation: "hardlink",
      searchRoot: dl,
    });

    expect(await list("lib")).toEqual(
      [
        "Movie (2020).mkv",
        "Movie (2020).en.srt",
        "Movie (2020).fr.forced.srt",
        "Movie (2020).idx",
        "Movie (2020).sub",
      ].sort(),
    );
    expect(await readFile(join(lib, "Movie (2020).en.srt"), "utf8")).toBe("en");
    expect(await readFile(join(lib, "Movie (2020).sub"), "utf8")).toBe("sub");
    // Hardlink mode leaves the download's copy seeding.
    expect(await list("dl")).toContain("Movie.2020.1080p.WEB-DL.en.srt");
  });

  it("moves the sidecars in move mode", async () => {
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    await seed({
      "dl/clip.mkv": "video",
      "dl/clip.en.srt": "en",
      "lib/clip.mkv": "video",
    });

    await importSubtitleSidecars({
      sourceVideo: join(dl, "clip.mkv"),
      destinationVideo: join(lib, "clip.mkv"),
      operation: "move",
      searchRoot: dl,
    });

    expect(await list("dl")).toEqual(["clip.mkv"]);
    expect(await list("lib")).toEqual(["clip.en.srt", "clip.mkv"]);
  });

  it("never takes a subtitle another video in the folder could claim", async () => {
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    await seed({
      "dl/film.mkv": "video",
      "dl/film.fr.mkv": "other",
      "dl/film.fr.srt": "other subtitle",
      "dl/film.en.srt": "this subtitle",
      "lib/Film (1999).mkv": "video",
    });

    await importSubtitleSidecars({
      sourceVideo: join(dl, "film.mkv"),
      destinationVideo: join(lib, "Film (1999).mkv"),
      operation: "hardlink",
      otherVideos: [join(dl, "film.mkv"), join(dl, "film.fr.mkv")],
      searchRoot: dl,
    });

    expect(await list("lib")).toEqual([
      "Film (1999).en.srt",
      "Film (1999).mkv",
    ]);
    expect(await list("dl")).toContain("film.fr.srt");
  });

  it("never overwrites an existing destination subtitle", async () => {
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    await seed({
      "dl/film.mkv": "video",
      "dl/film.en.srt": "new",
      "dl/film.fr.srt": "fr",
      "lib/Film (1999).mkv": "video",
      "lib/Film (1999).en.srt": "keep",
    });

    await importSubtitleSidecars({
      sourceVideo: join(dl, "film.mkv"),
      destinationVideo: join(lib, "Film (1999).mkv"),
      operation: "move",
      searchRoot: dl,
    });

    expect(await readFile(join(lib, "Film (1999).en.srt"), "utf8")).toBe(
      "keep",
    );
    expect(await readFile(join(lib, "Film (1999).fr.srt"), "utf8")).toBe("fr");
    // The skipped subtitle stays in the download when its target is taken.
    expect(await list("dl")).toContain("film.en.srt");
  });

  it("keeps a VobSub pair together when one target is taken", async () => {
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    await seed({
      "dl/film.mkv": "video",
      "dl/film.idx": "idx",
      "dl/film.sub": "sub",
      "lib/Film (1999).mkv": "video",
      "lib/Film (1999).sub": "keep",
    });

    await importSubtitleSidecars({
      sourceVideo: join(dl, "film.mkv"),
      destinationVideo: join(lib, "Film (1999).mkv"),
      operation: "move",
      searchRoot: dl,
    });

    expect(await list("lib")).toEqual(["Film (1999).mkv", "Film (1999).sub"]);
    expect(await list("dl")).toContain("film.idx");
    expect(await list("dl")).toContain("film.sub");
  });

  it("imports a Subs folder's per-episode subtitles by episode number", async () => {
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    await seed({
      "dl/Show.S01E01.1080p.mkv": "e1",
      "dl/Show.S01E02.1080p.mkv": "e2",
      "dl/Subs/English/Show.S01E01.srt": "e1 english",
      "dl/Subs/French/Show.S01E02.srt": "e2 french",
      "dl/Subs/Show.S01E01.en.forced.srt": "e1 forced",
      "dl/Subs/Show.S01E02.1080p.srt": "e2 plain",
      "lib/Show - S01E01.mkv": "e1",
      "lib/Show - S01E02.mkv": "e2",
    });
    const videos = [
      join(dl, "Show.S01E01.1080p.mkv"),
      join(dl, "Show.S01E02.1080p.mkv"),
    ];

    await importSubtitleSidecars({
      sourceVideo: videos[0],
      destinationVideo: join(lib, "Show - S01E01.mkv"),
      operation: "hardlink",
      otherVideos: videos,
      searchRoot: dl,
    });
    await importSubtitleSidecars({
      sourceVideo: videos[1],
      destinationVideo: join(lib, "Show - S01E02.mkv"),
      operation: "hardlink",
      otherVideos: videos,
      searchRoot: dl,
    });

    expect(await list("lib")).toEqual(
      [
        "Show - S01E01.english.srt",
        "Show - S01E01.en.forced.srt",
        "Show - S01E02.french.srt",
        "Show - S01E02.srt",
        "Show - S01E01.mkv",
        "Show - S01E02.mkv",
      ].sort(),
    );
    expect(await readFile(join(lib, "Show - S01E01.english.srt"), "utf8")).toBe(
      "e1 english",
    );
    expect(await readFile(join(lib, "Show - S01E02.french.srt"), "utf8")).toBe(
      "e2 french",
    );
    expect(await readFile(join(lib, "Show - S01E02.srt"), "utf8")).toBe(
      "e2 plain",
    );
  });

  it("does not import another show's Subs subtitle with the same episode number", async () => {
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    await seed({
      "dl/Show.S01E01.mkv": "video",
      "dl/Subs/Show.S01E01.en.srt": "right show",
      "dl/other/OtherShow.S01E01.mkv": "other",
      "dl/other/Subs/OtherShow.S01E01.en.srt": "wrong show",
      "lib/Show - S01E01.mkv": "video",
    });
    await importSubtitleSidecars({
      sourceVideo: join(dl, "Show.S01E01.mkv"),
      destinationVideo: join(lib, "Show - S01E01.mkv"),
      operation: "move",
      searchRoot: dl,
    });

    expect(await list("lib")).toEqual([
      "Show - S01E01.en.srt",
      "Show - S01E01.mkv",
    ]);
    expect(await readFile(join(lib, "Show - S01E01.en.srt"), "utf8")).toBe(
      "right show",
    );
    expect(
      await readFile(join(dl, "other/Subs/OtherShow.S01E01.en.srt"), "utf8"),
    ).toBe("wrong show");
  });

  it("imports Subs subtitles for absolute-numbered episodes", async () => {
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    await seed({
      "dl/Show - 01 [1080p].mkv": "e1",
      "dl/Show - 02 [1080p].mkv": "e2",
      "dl/Subs/Show - 01.en.srt": "absolute episode one",
      "lib/Show - S01E01.mkv": "e1",
    });
    const videos = [
      join(dl, "Show - 01 [1080p].mkv"),
      join(dl, "Show - 02 [1080p].mkv"),
    ];

    await importSubtitleSidecars({
      sourceVideo: videos[0],
      destinationVideo: join(lib, "Show - S01E01.mkv"),
      operation: "hardlink",
      otherVideos: videos,
      searchRoot: dl,
    });

    expect(await list("lib")).toEqual([
      "Show - S01E01.en.srt",
      "Show - S01E01.mkv",
    ]);
    expect(await readFile(join(lib, "Show - S01E01.en.srt"), "utf8")).toBe(
      "absolute episode one",
    );
  });

  it("accepts a bare episode-only subtitle without a show title", async () => {
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    await seed({
      "dl/Show.S01E01.mkv": "e1",
      "dl/Subs/S01E01.en.srt": "bare episode",
      "lib/Show - S01E01.mkv": "e1",
    });

    await importSubtitleSidecars({
      sourceVideo: join(dl, "Show.S01E01.mkv"),
      destinationVideo: join(lib, "Show - S01E01.mkv"),
      operation: "hardlink",
      otherVideos: [join(dl, "Show.S01E01.mkv")],
      searchRoot: dl,
    });

    expect(await readFile(join(lib, "Show - S01E01.en.srt"), "utf8")).toBe(
      "bare episode",
    );
  });

  it("imports a language-named subtitle from Subs/ for a single video", async () => {
    const dl = join(root, "dl");
    const lib = join(root, "lib");
    await seed({
      "dl/Movie.2020.mkv": "video",
      "dl/Subs/English.srt": "english",
      "dl/Subs/fr.forced.srt": "french forced",
      "lib/Movie (2020).mkv": "video",
    });

    await importSubtitleSidecars({
      sourceVideo: join(dl, "Movie.2020.mkv"),
      destinationVideo: join(lib, "Movie (2020).mkv"),
      operation: "hardlink",
      otherVideos: [join(dl, "Movie.2020.mkv")],
      searchRoot: dl,
    });

    expect(await list("lib")).toEqual(
      [
        "Movie (2020).english.srt",
        "Movie (2020).fr.forced.srt",
        "Movie (2020).mkv",
      ].sort(),
    );
  });

  it("does not throw on a missing source or taken destination", async () => {
    const lib = join(root, "lib");
    await seed({
      "dl/film.mkv": "video",
      "dl/film.en.srt": "new",
      "lib/Film (1999).mkv": "video",
    });
    await mkdir(join(root, "missing.mkv"));

    await expect(
      importSubtitleSidecars({
        sourceVideo: join(root, "missing.mkv"),
        destinationVideo: join(lib, "Film (1999).mkv"),
        operation: "hardlink",
        searchRoot: root,
      }),
    ).resolves.toBeUndefined();
    await mkdir(join(lib, "Film (1999).en.srt"));
    await expect(
      importSubtitleSidecars({
        sourceVideo: join(root, "dl/film.mkv"),
        destinationVideo: join(lib, "Film (1999).mkv"),
        operation: "hardlink",
        searchRoot: join(root, "dl"),
      }),
    ).resolves.toBeUndefined();
  });
});

describe("detachSubtitleSidecars", () => {
  it("renames old subtitles to a suffix players ignore", async () => {
    await seed({
      "film.mkv": "video",
      "film.srt": "plain",
      "film.en.srt": "en",
      "film.idx": "idx",
      "film.sub": "sub",
      "film.fr.mkv": "other",
      "film.fr.srt": "other",
      "film.srt.rawkoon-old": "previous",
    });

    await detachSubtitleSidecars({ videoPath: join(root, "film.mkv") });

    expect(await list()).toEqual(
      [
        "film.mkv",
        "film.fr.mkv",
        "film.fr.srt",
        "film.srt.rawkoon-old",
        "film.srt.rawkoon-old.2",
        "film.en.srt.rawkoon-old",
        "film.idx.rawkoon-old",
        "film.sub.rawkoon-old",
      ].sort(),
    );
    expect(await readFile(join(root, "film.en.srt.rawkoon-old"), "utf8")).toBe(
      "en",
    );
    expect(await readFile(join(root, "film.srt.rawkoon-old.2"), "utf8")).toBe(
      "plain",
    );
  });

  it("detaches a replacement's old subtitles even when another video has the same stem", async () => {
    await seed({
      "film.mkv": "old",
      "film.mp4": "new",
      "film.srt": "old subtitles",
    });

    await detachSubtitleSidecars({
      videoPath: join(root, "film.mkv"),
      ignorePaths: [join(root, "film.mp4")],
    });

    expect(await list()).toEqual(
      ["film.mkv", "film.mp4", "film.srt.rawkoon-old"].sort(),
    );
    expect(await readFile(join(root, "film.mp4"), "utf8")).toBe("new");
    expect(await readFile(join(root, "film.srt.rawkoon-old"), "utf8")).toBe(
      "old subtitles",
    );
  });

  it("does not let an ignored path in another folder shield a video here", async () => {
    await seed({
      "film.mkv": "old",
      "film.fr.mkv": "other",
      "film.fr.srt": "other subtitle",
      "other/film.fr.mkv": "other release",
    });

    await detachSubtitleSidecars({
      videoPath: join(root, "film.mkv"),
      ignorePaths: [join(root, "other", "film.fr.mkv")],
    });

    expect(await list()).toContain("film.fr.srt");
    expect(await list()).not.toContain("film.fr.srt.rawkoon-old");
  });

  it("does not throw when the folder cannot be read", async () => {
    await expect(
      detachSubtitleSidecars({ videoPath: join(root, "missing", "film.mkv") }),
    ).resolves.toBeUndefined();
  });
});
