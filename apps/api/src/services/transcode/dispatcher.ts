import { cpus } from "node:os";
import type {
  TranscodeLiveProgress,
  TranscodeStep,
} from "@rawkoon/shared/types";
import {
  finalPathFor,
  tmpPathFor,
} from "@rawkoon/api/services/transcode/outputPath";
import {
  type PipelineDeps,
  type PipelineResult,
  runPipeline,
} from "@rawkoon/api/services/transcode/pipeline";
import { isInsideWindow } from "@rawkoon/api/services/transcode/queueMath";
import type {
  ClaimedJob,
  TranscodeRepo,
} from "@rawkoon/api/services/transcode/repo";
import { recoverSwap } from "@rawkoon/api/services/transcode/swap";
import { renameSubtitleSidecars } from "@rawkoon/api/services/library/renameSidecars";
import { basename, extname } from "node:path";

export interface TranscodeNotifier {
  jobFailed(job: ClaimedJob, error: string): Promise<void>;
  batchFinished(
    job: ClaimedJob,
    s: {
      done: number;
      failed: number;
      savedBytes: bigint;
      pendingSeedBytes: bigint;
    },
  ): Promise<void>;
}

export interface TranscodeActivityNotifier {
  start(job: ClaimedJob): Promise<void>;
  update(
    job: ClaimedJob,
    step: TranscodeStep,
    progress: TranscodeLiveProgress | null,
  ): Promise<void>;
  end(job: ClaimedJob, status: "done" | "failed" | "cancelled"): Promise<void>;
}

const TICK_MS = 10_000;
const PERSIST_MS = 15_000;

export class TranscodeDispatcher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: {
    id: number;
    mediaFileId: number | null;
    abort: AbortController;
    live: TranscodeLiveProgress | null;
  } | null = null;
  private busy: Promise<void> | null = null;
  private shuttingDown = false;

  constructor(
    private repo: TranscodeRepo,
    private deps: PipelineDeps,
    private notifier: TranscodeNotifier,
    private now: () => Date = () => new Date(),
    private defaultThreads: () => number = () => Math.max(1, cpus().length - 2),
    private activityNotifier?: TranscodeActivityNotifier,
  ) {}

  start(): void {
    if (this.timer) return;
    void this.recover()
      .catch((e) => console.error("[transcode] boot recovery failed:", e))
      .finally(() => {
        this.timer = setInterval(() => void this.tick(), TICK_MS);
      });
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // A restart re-queues the running job; the pipeline ignores the abort once replace has started.
    this.shuttingDown = true;
    this.running?.abort.abort();
    await this.busy;
  }

  runningJobId(): number | null {
    return this.running?.id ?? null;
  }

  /** The library file the running job is writing next to, if any. */
  encodingFileId(): number | null {
    return this.running?.mediaFileId ?? null;
  }

  live(jobId: number): TranscodeLiveProgress | null {
    return this.running?.id === jobId ? this.running.live : null;
  }

  cancel(jobId: number): boolean {
    if (this.running?.id !== jobId) return false;
    this.running.abort.abort();
    return true;
  }

  async recover(): Promise<void> {
    for (const job of await this.repo.runningJobs()) {
      try {
        if (job.source && (await this.recoverFiles(job))) {
          void this.activityNotifier
            ?.end(job, "done")
            .catch((e) =>
              console.warn("[transcode] Live Activity recovery end failed:", e),
            );
          continue;
        }
        await this.repo.requeue(job.id);
        void this.activityNotifier
          ?.end(job, "cancelled")
          .catch((e) =>
            console.warn("[transcode] Live Activity recovery end failed:", e),
          );
      } catch (e) {
        console.error(`[transcode] recovery failed for job ${job.id}:`, e);
      }
    }
  }

  /** Returns true when the job's output was already in place and has been registered. */
  private async recoverFiles(job: ClaimedJob): Promise<boolean> {
    const source = job.source!;
    const { fs } = this.deps;
    const src = this.deps.mapPath(source.dbPath);
    const tmp = tmpPathFor(src);
    const h =
      job.settings.resolution === "keep" ? null : job.settings.resolution;
    const final = finalPathFor(src, h);
    const probeOk = async (path: string) => {
      try {
        return await this.deps.probe(path);
      } catch {
        return null;
      }
    };
    const swap = await recoverSwap({
      source: src,
      final,
      tmp,
      fs,
      verify: async (x) => (await probeOk(x)) != null,
    });
    const renamed =
      final !== src &&
      basename(final, extname(final)) !== basename(src, extname(src));
    // A rolled-back swap left the source in place; undo any subtitle move too.
    if (swap === "restored-orig" && renamed)
      await renameSubtitleSidecars({
        videoFrom: final,
        videoTo: src,
        trackedPaths: [],
      });

    let swapped = false;
    if (
      swap !== "restored-orig" &&
      (job.step === "replace" || job.step === "rescan") &&
      (await fs.exists(final))
    ) {
      const out = await probeOk(final);
      if (out?.video?.codec === job.settings.codec) {
        if (final === src) {
          const live = await this.deps.fingerprint(src);
          swapped =
            swap === "kept-final" ||
            !live ||
            live.sizeBytes !== source.sizeBytes;
        } else {
          const tmpSize = await fs.size(tmp);
          const ours =
            tmpSize != null
              ? (await fs.size(final)) === tmpSize
              : !(await fs.exists(src));
          if (ours) {
            await fs.unlink(src).catch(() => {});
            swapped = true;
          }
        }
        if (swapped) {
          if (renamed)
            await renameSubtitleSidecars({
              videoFrom: src,
              videoTo: final,
              trackedPaths: [],
            });
          await this.deps.rescan(
            `${job.mediaFileId}|${finalPathFor(source.dbPath, h)}`,
          );
          await this.repo.finish(job.id, {
            ok: true,
            outputBytes: out.sizeBytes,
            nlink: 1,
            finalDbPath: final,
          });
        }
      }
    }
    await fs.unlink(tmp).catch(() => {});
    return swapped;
  }

  async tick(): Promise<void> {
    try {
      await this.tickOnce();
    } catch (e) {
      console.error("[transcode] tick failed:", e);
    }
  }

  private async tickOnce(): Promise<void> {
    if (this.busy || this.shuttingDown) return;
    const settings = await this.repo.getSettings();
    if (settings.paused) return;
    if (
      settings.window_enabled &&
      !isInsideWindow(this.now(), settings.window_start, settings.window_end)
    )
      return;
    const job = await this.repo.claimNext();
    if (!job) return;
    this.busy = this.execute(
      job,
      settings.cpu_threads ?? this.defaultThreads(),
      {
        avg: settings.ssim_threshold,
        min: settings.ssim_clip_min,
      },
    ).finally(() => {
      this.busy = null;
      this.running = null;
    });
    await this.busy;
  }

  private async execute(
    job: ClaimedJob,
    threads: number,
    thresholds: { avg: number; min: number },
  ): Promise<void> {
    const abort = new AbortController();
    this.running = {
      id: job.id,
      mediaFileId: job.mediaFileId,
      abort,
      live: null,
    };
    let lastPersist = 0;
    let lastActivityUpdate = 0;
    let currentStep: TranscodeStep = "preflight";
    // end() waits on this: a job that fails fast must not end before start() claims the devices.
    const activityStarted =
      this.activityNotifier
        ?.start(job)
        .catch((e) =>
          console.warn("[transcode] Live Activity start failed:", e),
        ) ?? Promise.resolve();
    // PipelineDeps.rescan takes one argument; the file id travels in the token (split in index.ts).
    const deps: PipelineDeps = {
      ...this.deps,
      rescan: (finalDbPath) =>
        this.deps.rescan(`${job.mediaFileId}|${finalDbPath}`),
    };
    const result = job.source
      ? await runPipeline(
          {
            id: job.id,
            settings: job.settings,
            estimatedBytes: job.estimatedBytes,
            source: job.source,
          },
          deps,
          {
            // Awaited so "replace" is durable before the swap; boot recovery keys off it.
            onStep: async (step) => {
              currentStep = step;
              await this.repo.markStep(job.id, step).catch(() => {});
              void this.activityNotifier
                ?.update(job, step, this.running?.live ?? null)
                .catch((e) =>
                  console.warn("[transcode] Live Activity step failed:", e),
                );
            },
            onProgress: (p) => {
              if (this.running) this.running.live = p;
              if (Date.now() - lastPersist > PERSIST_MS) {
                lastPersist = Date.now();
                void this.repo.saveProgress(job.id, p.progress).catch(() => {});
              }
              if (Date.now() - lastActivityUpdate >= 15_000) {
                lastActivityUpdate = Date.now();
                void this.activityNotifier
                  ?.update(job, currentStep, p)
                  .catch((e) =>
                    console.warn("[transcode] Live Activity update failed:", e),
                  );
              }
            },
          },
          { signal: abort.signal, threads, thresholds },
        )
      : ({
          ok: false,
          cancelled: false,
          error: "File no longer in library",
        } as const);

    try {
      if (!result.ok && result.cancelled && this.shuttingDown) {
        await this.repo.requeue(job.id);
        return;
      }
      await this.repo.finish(job.id, result);
    } catch (e) {
      console.error(
        `[transcode] could not record the result of job ${job.id}:`,
        e,
      );
      return;
    }
    const status = result.ok
      ? "done"
      : result.cancelled
        ? "cancelled"
        : "failed";
    void activityStarted
      .then(() => this.activityNotifier?.end(job, status))
      .catch((e) => console.warn("[transcode] Live Activity end failed:", e));
    // Notifications enqueue through Valkey, which can block while it is down; never hold the queue for them.
    void this.notify(job, result).catch((e) =>
      console.warn("[transcode] notification failed:", e),
    );
  }

  private async notify(job: ClaimedJob, result: PipelineResult): Promise<void> {
    if (!result.ok && !result.cancelled)
      await this.notifier.jobFailed(job, result.error);
    if ((await this.repo.batchRemaining(job.batchId)) === 0) {
      await this.notifier.batchFinished(
        job,
        await this.repo.batchSummary(job.batchId),
      );
    }
  }
}
