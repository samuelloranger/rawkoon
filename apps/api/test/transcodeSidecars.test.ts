import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscodeJobSettings } from "@rawkoon/shared/types";
import { parseProbe } from "@rawkoon/api/services/transcode/probe";
import {
  type PipelineDeps,
  type PipelineJob,
  runPipeline,
} from "@rawkoon/api/services/transcode/pipeline";
import {
  finalPathFor,
  tmpPathFor,
} from "@rawkoon/api/services/transcode/outputPath";
import { nodeSwapFs } from "@rawkoon/api/services/transcode/swap";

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
  dir = await mkdtemp(join(tmpdir(), "transcode-sidecars-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

describe("re-encode keeps subtitle sidecars matched", () => {
  it("moves sidecars to the downscaled path after the swap", async () => {
    const src = join(dir, "Movie [2160p].mkv");
    const final = finalPathFor(src, 1080);
    await writeFile(src, "old video");
    await writeFile(join(dir, "Movie [2160p].en.srt"), "en");
    await writeFile(join(dir, "Movie [2160p].idx"), "idx");
    await writeFile(join(dir, "Movie [2160p].sub"), "sub");

    const env = (): PipelineDeps => ({
      mapPath: (p) => p,
      probe: async (path) => (path === src ? srcProbe : outProbe),
      run: async (args) => {
        if (!args.includes("-lavfi")) {
          await writeFile(args.at(-1) as string, "new video");
        }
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
    });

    const job: PipelineJob = {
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

    const result = await runPipeline(
      job,
      env(),
      { onStep: () => {}, onProgress: () => {} },
      {
        signal: new AbortController().signal,
        threads: 2,
        thresholds: { avg: 0.97, min: 0.95 },
      },
    );

    expect(result.ok).toBe(true);
    expect(await readFile(final, "utf8")).toBe("new video");
    expect(await exists(src)).toBe(false);
    expect(await exists(join(dir, "Movie [2160p].en.srt"))).toBe(false);
    expect(await readFile(join(dir, "Movie [1080p].en.srt"), "utf8")).toBe(
      "en",
    );
    expect(await readFile(join(dir, "Movie [1080p].idx"), "utf8")).toBe("idx");
    expect(await readFile(join(dir, "Movie [1080p].sub"), "utf8")).toBe("sub");
    expect(await exists(tmpPathFor(src))).toBe(false);
  });
});
