import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscodeJobSettings } from "@rawkoon/shared/types";

const realFs = { ...(await import("node:fs/promises")) };
let failSubtitleRenames = false;
let failReaddirFor: string | null = null;
mock.module("node:fs/promises", () => ({
  ...realFs,
  rename: async (from: string, to: string) => {
    if (failSubtitleRenames && from.endsWith(".srt"))
      throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    return realFs.rename(from, to);
  },
  readdir: (path: string, options?: unknown) => {
    if (failReaddirFor && path === failReaddirFor)
      return Promise.reject(
        Object.assign(new Error("EACCES"), { code: "EACCES" }),
      );
    return realFs.readdir(path, options as never);
  },
}));

const { parseProbe } = await import("@rawkoon/api/services/transcode/probe");
const { runPipeline } = await import(
  "@rawkoon/api/services/transcode/pipeline"
);
const { finalPathFor } = await import(
  "@rawkoon/api/services/transcode/outputPath"
);
const { nodeSwapFs } = await import("@rawkoon/api/services/transcode/swap");

const settings: TranscodeJobSettings = {
  codec: "hevc",
  encoder: "software",
  resolution: "1080",
  mode: "quality",
  preset: "balanced",
  speed: "default",
  convertLosslessAudio: false,
};
const srcProbe = parseProbe({
  format: { duration: "100", size: "1000" },
  streams: [
    {
      index: 0,
      codec_type: "video",
      codec_name: "h264",
      width: 3840,
      height: 2160,
      r_frame_rate: "24/1",
    },
  ],
});
const outProbe = parseProbe({
  format: { duration: "100", size: "400" },
  streams: [
    {
      index: 0,
      codec_type: "video",
      codec_name: "hevc",
      width: 1920,
      height: 1080,
      r_frame_rate: "24/1",
    },
  ],
});
const fp = { sizeBytes: 1000n, mtimeMs: 5n, dev: "1", ino: "2" };

let dir: string;
beforeEach(async () => {
  dir = await realFs.mkdtemp(join(tmpdir(), "transcode-sub-fail-"));
  failSubtitleRenames = false;
  failReaddirFor = null;
});
afterEach(async () => {
  await realFs.rm(dir, { recursive: true, force: true });
});

const exists = (path: string) =>
  realFs.access(path).then(
    () => true,
    () => false,
  );

async function runWith(dirPath: string) {
  const src = join(dirPath, "Movie [2160p].mkv");
  await realFs.writeFile(src, "old video");
  await realFs.writeFile(join(dirPath, "Movie [2160p].en.srt"), "en");
  const job = {
    id: 1,
    settings,
    estimatedBytes: 400n,
    source: {
      dbPath: src,
      sizeBytes: 1000n,
      fileMtimeMs: 5n,
      fileDev: "1",
      fileIno: "2",
    },
  };
  return runPipeline(
    job,
    {
      mapPath: (p: string) => p,
      probe: async (path: string) => (path === src ? srcProbe : outProbe),
      run: async (args: string[]) => {
        if (!args.includes("-lavfi"))
          await realFs.writeFile(args.at(-1) as string, "new video");
        return {
          code: 0,
          signal: null,
          stderr: args.includes("-lavfi") ? "SSIM All:0.990 (20)" : "",
          aborted: false,
        };
      },
      fingerprint: async () => fp,
      nlink: async () => 1,
      freeBytes: async () => 10_000n,
      fs: nodeSwapFs,
      capabilities: async () => ({
        combos: [{ codec: "hevc", encoder: "software" }],
        vaapiDevice: null,
        deviceLabel: null,
        vaapiUnavailableReason: "none",
      }),
      rescan: async () => {},
    } as never,
    { onStep: () => {}, onProgress: () => {} },
    {
      signal: new AbortController().signal,
      threads: 2,
      thresholds: { avg: 0.97, min: 0.95 },
    },
  );
}

describe("re-encode subtitle failure isolation", () => {
  it("keeps the re-encode when moving a subtitle fails", async () => {
    failSubtitleRenames = true;
    const result = await runWith(dir);

    expect(result.ok).toBe(true);
    expect(
      await exists(finalPathFor(join(dir, "Movie [2160p].mkv"), 1080)),
    ).toBe(true);
    expect(await exists(join(dir, "Movie [2160p].en.srt"))).toBe(true);
  });

  it("keeps the re-encode when reading subtitles fails", async () => {
    failReaddirFor = dir;
    const result = await runWith(dir);

    expect(result.ok).toBe(true);
    expect(
      await exists(finalPathFor(join(dir, "Movie [2160p].mkv"), 1080)),
    ).toBe(true);
    expect(await exists(join(dir, "Movie [2160p].en.srt"))).toBe(true);
  });
});
