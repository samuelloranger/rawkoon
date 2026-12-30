import type { JobsOptions, Queue } from "bullmq";
import { strictInt } from "@rawkoon/api/utils/strictInt";
import { Hono } from "hono";
import { z } from "zod";

import { badRequest, ok, loggedServerError } from "@rawkoon/api/errors";
import type { Env } from "@rawkoon/api/honoEnv";
import {
  libraryMigrateQueue,
  libraryReindexLanguagesQueue,
  libraryRemuxQueue,
} from "@rawkoon/api/services/queueService";
import { getNextRssRunAt } from "@rawkoon/api/services/rss/rssNextRun";
import { createContractSseResponse } from "@rawkoon/api/utils/sse";
import {
  assertSseContractIDs,
  SSE_ROUTE_DECLARATIONS,
} from "@rawkoon/api/contracts/sseContract";
import type { LibraryMigrateProgress } from "@rawkoon/api/services/jobs/libraryMigrateTypes";
import type { LibraryReindexLanguagesProgress } from "@rawkoon/api/services/jobs/libraryReindexLanguagesWorker";
import type { LibraryRemuxJobData } from "@rawkoon/api/services/jobs/libraryRemuxWorker";
import {
  getLastRssRun,
  getRssRunHistory,
} from "@rawkoon/api/services/rss/rssRunStatus";
import {
  libraryEventBus,
  type LibraryLandedEvent,
} from "@rawkoon/api/services/libraryEvents";
import type { SearchResultEvent } from "@rawkoon/shared/types";
import { sessionSignal } from "@rawkoon/api/middleware/auth";
import { ensureAdmin, requireUser } from "@rawkoon/api/middleware/hono/auth";
import { jsonV } from "@rawkoon/api/middleware/validate";

/** BullMQ ignores `add` for an existing id in any state, so a finished job must be removed first or the rerun never happens. */
export async function enqueueFresh(
  queue: Queue,
  name: string,
  data: object,
  jobId: string,
  opts: JobsOptions = {},
): Promise<{ running: true } | { running: false; jobId: string | undefined }> {
  const existing = await queue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state !== "completed" && state !== "failed") return { running: true };
    try {
      await existing.remove();
    } catch {
      // Locked or removed by a concurrent request: only a job that still exists blocks the add.
      if (await queue.getJob(jobId)) return { running: true };
    }
  }
  const job = await queue.add(name, data, { ...opts, jobId });
  return { running: false, jobId: job?.id };
}

/**
 * POST /api/library/reindex-languages
 * GET /api/library/reindex-languages/status
 * POST /api/library/files/:fileId/remux
 * GET /api/library/files/:fileId/remux/status
 * GET /api/library/events (SSE)
 * GET /api/library/rss-status
 * POST /api/library/migrate
 * GET /api/library/migrate/status
 */
export const libraryJobWorkerRoutes = new Hono<Env>()
  .post("/reindex-languages", requireUser, async (c) => {
    const denied = ensureAdmin(c.get("user"));
    if (denied) return denied;
    try {
      const r = await enqueueFresh(
        libraryReindexLanguagesQueue,
        "library-reindex-languages",
        {},
        "library-reindex-languages-singleton",
      );
      if (r.running) {
        return badRequest("A language reindex job is already running");
      }
      return ok({ job_id: r.jobId });
    } catch (error) {
      return loggedServerError("Failed to enqueue reindex job", error);
    }
  })

  .get("/reindex-languages/status", requireUser, async () => {
    try {
      const [active, waiting, completed, failed] = await Promise.all([
        libraryReindexLanguagesQueue.getJobs(["active"]),
        libraryReindexLanguagesQueue.getJobs(["waiting"]),
        libraryReindexLanguagesQueue.getJobs(["completed"], 0, 1, false),
        libraryReindexLanguagesQueue.getJobs(["failed"], 0, 1, false),
      ]);
      const job = active[0] ?? waiting[0] ?? completed[0] ?? failed[0] ?? null;
      if (!job) {
        return ok({
          state: "unknown",
          job_id: null,
          progress: null,
          result: null,
          error: null,
          started_at: null,
          finished_at: null,
        });
      }
      const state = await job.getState();
      const progress =
        (job.progress as LibraryReindexLanguagesProgress | null | number) ??
        null;
      const typedProgress =
        typeof progress === "object" && progress !== null
          ? (progress as LibraryReindexLanguagesProgress)
          : null;
      return ok({
        job_id: job.id ?? null,
        state,
        progress: typedProgress,
        result: state === "completed" ? (job.returnvalue ?? null) : null,
        error: state === "failed" ? (job.failedReason ?? null) : null,
        started_at: job.processedOn
          ? new Date(job.processedOn).toISOString()
          : null,
        finished_at: job.finishedOn
          ? new Date(job.finishedOn).toISOString()
          : null,
      });
    } catch (error) {
      return loggedServerError("Failed to fetch reindex status", error);
    }
  })

  .post(
    "/files/:fileId/remux",
    requireUser,
    jsonV(
      z.object({
        keep_audio_track_indices: z.array(z.number()),
        keep_subtitle_track_indices: z.array(z.number()),
      }),
    ),
    async (c) => {
      const denied = ensureAdmin(c.get("user"));
      if (denied) return denied;
      const fileId = strictInt(c.req.param("fileId"));
      if (!Number.isFinite(fileId)) return badRequest("Invalid file id");
      const body = c.req.valid("json");
      if (!body.keep_audio_track_indices.length)
        return badRequest("At least one audio track must be kept");
      try {
        const jobId = `library-remux-file-${fileId}`;
        const r = await enqueueFresh(
          libraryRemuxQueue,
          "library-remux-file",
          {
            file_id: fileId,
            keep_audio_track_indices: body.keep_audio_track_indices,
            keep_subtitle_track_indices: body.keep_subtitle_track_indices,
          } satisfies LibraryRemuxJobData,
          jobId,
        );
        if (r.running) {
          return badRequest("A remux job for this file is already queued");
        }
        return ok({ job_id: r.jobId });
      } catch (error) {
        return loggedServerError("Failed to enqueue remux job", error);
      }
    },
  )

  .get("/files/:fileId/remux/status", requireUser, async (c) => {
    const fileId = strictInt(c.req.param("fileId"));
    if (!Number.isFinite(fileId)) return badRequest("Invalid file id");
    try {
      const jobId = `library-remux-file-${fileId}`;
      const job = await libraryRemuxQueue.getJob(jobId);
      if (!job) {
        return ok({
          state: "unknown",
          job_id: null,
          result: null,
          error: null,
        });
      }
      const state = await job.getState();
      return ok({
        job_id: job.id ?? null,
        state,
        result: state === "completed" ? (job.returnvalue ?? null) : null,
        error: state === "failed" ? (job.failedReason ?? null) : null,
      });
    } catch (error) {
      return loggedServerError("Failed to fetch remux status", error);
    }
  })

  .get("/events", requireUser, (c) => {
    assertSseContractIDs(SSE_ROUTE_DECLARATIONS.libraryEvents.ids);
    const enc = new TextEncoder();
    let closed = false;
    let controller: ReadableStreamDefaultController<Uint8Array>;

    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        controller = ctrl;
      },
      cancel() {
        closed = true;
      },
    });

    function send(chunk: string) {
      if (closed) return;
      try {
        controller.enqueue(enc.encode(chunk));
      } catch {
        closed = true;
      }
    }

    // `kind` lets one connection serve both domains. Media events keep their
    // original shape so an older client still understands them.
    function onUpdate(payload: { mediaId: number; ts: number }) {
      send(`data: ${JSON.stringify({ kind: "media", ...payload })}\n\n`);
    }

    function onBookUpdate(payload: { bookId: number; ts: number }) {
      send(`data: ${JSON.stringify({ kind: "book", ...payload })}\n\n`);
    }

    function onDownloadProgress(payload: {
      mediaId: number;
      downloads: unknown[];
      ts: number;
    }) {
      send(
        `data: ${JSON.stringify({ kind: "download-progress", ...payload })}\n\n`,
      );
    }

    function onLanded(payload: LibraryLandedEvent) {
      send(`data: ${JSON.stringify({ kind: "landed", ...payload })}\n\n`);
    }

    function onSearchResult(payload: Omit<SearchResultEvent, "kind">) {
      send(
        `data: ${JSON.stringify({ ...payload, kind: "search_result" })}\n\n`,
      );
    }

    function onSeedState(payload: { torrents: unknown[]; ts: number }) {
      send(`data: ${JSON.stringify({ kind: "seed-state", ...payload })}\n\n`);
    }
    // Seeding data and search results are admin-only; other users never receive them.
    const receivesAdminEvents = c.get("user")?.is_admin === true;

    libraryEventBus.on("update", onUpdate);
    libraryEventBus.on("book-update", onBookUpdate);
    libraryEventBus.on("landed", onLanded);
    libraryEventBus.on("download-progress", onDownloadProgress);
    // Searches are admin-only actions, so only admins follow their results.
    if (receivesAdminEvents)
      libraryEventBus.on("search-result", onSearchResult);
    if (receivesAdminEvents) libraryEventBus.on("seed-state", onSeedState);
    const heartbeat = setInterval(() => send(": ping\n\n"), 15_000);

    sessionSignal(c.req.raw).addEventListener("abort", () => {
      closed = true;
      libraryEventBus.off("update", onUpdate);
      libraryEventBus.off("book-update", onBookUpdate);
      libraryEventBus.off("landed", onLanded);
      libraryEventBus.off("download-progress", onDownloadProgress);
      libraryEventBus.off("search-result", onSearchResult);
      libraryEventBus.off("seed-state", onSeedState);
      clearInterval(heartbeat);
      try {
        controller.close();
      } catch (e) {
        console.warn("[library SSE] controller.close on abort:", e);
      }
    });

    send(`data: ${JSON.stringify({ connected: true, ts: Date.now() })}\n\n`);

    // Headers go on the Response directly (framework-neutral; Hono has no
    // `set.headers`).
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  })

  .get("/rss-status", requireUser, async () => {
    try {
      const [lastRun, history, nextRunAt] = await Promise.all([
        getLastRssRun(),
        getRssRunHistory(),
        getNextRssRunAt(),
      ]);
      return ok({
        server_time: new Date().toISOString(),
        last_run: lastRun,
        history,
        next_run_at: nextRunAt,
      });
    } catch (error) {
      return loggedServerError("Failed to fetch RSS status", error);
    }
  })

  .post(
    "/migrate",
    requireUser,
    jsonV(
      z.object({
        source: z.union([
          z.literal("radarr"),
          z.literal("sonarr"),
          z.literal("both"),
        ]),
        radarr_url: z.string().optional(),
        radarr_api_key: z.string().optional(),
        sonarr_url: z.string().optional(),
        sonarr_api_key: z.string().optional(),
      }),
    ),
    async (c) => {
      const denied = ensureAdmin(c.get("user"));
      if (denied) return denied;

      const { source, radarr_url, radarr_api_key, sonarr_url, sonarr_api_key } =
        c.req.valid("json");

      try {
        const r = await enqueueFresh(
          libraryMigrateQueue,
          "library-migrate",
          {
            source,
            requested_by: c.get("user").id,
            radarr_url: radarr_url?.trim() || undefined,
            radarr_api_key: radarr_api_key?.trim() || undefined,
            sonarr_url: sonarr_url?.trim() || undefined,
            sonarr_api_key: sonarr_api_key?.trim() || undefined,
          },
          "library-migrate-singleton",
        );
        if (r.running) {
          return badRequest("A migration job is already running");
        }
        return ok({ job_id: r.jobId });
      } catch (error) {
        return loggedServerError("Failed to enqueue migration job", error);
      }
    },
  )

  .get("/migrate/status", requireUser, (c) => {
    return createContractSseResponse(
      SSE_ROUTE_DECLARATIONS.libraryMigrateStatus.ids[0],
      {
        signal: sessionSignal(c.req.raw),
        logLabel: "LibraryMigrate",
        intervalMs: (data) => {
          if ((data as { state?: string })?.state === "active") return 1500;
          return 3000;
        },
        poll: async () => {
          const [active, waiting, completed, failed] = await Promise.all([
            libraryMigrateQueue.getJobs(["active"]),
            libraryMigrateQueue.getJobs(["waiting"]),
            libraryMigrateQueue.getJobs(["completed"], 0, 1, false),
            libraryMigrateQueue.getJobs(["failed"], 0, 1, false),
          ]);

          const job =
            active[0] ?? waiting[0] ?? completed[0] ?? failed[0] ?? null;

          if (!job) {
            return {
              state: "unknown",
              job_id: null,
              progress: null,
              result: null,
              error: null,
              started_at: null,
              finished_at: null,
            };
          }

          const state = await job.getState();
          const progress =
            (job.progress as LibraryMigrateProgress | null | number) ?? null;
          const typedProgress =
            typeof progress === "object" && progress !== null
              ? (progress as LibraryMigrateProgress)
              : null;

          return {
            job_id: job.id ?? null,
            state,
            progress: typedProgress,
            result: state === "completed" ? (job.returnvalue ?? null) : null,
            error: state === "failed" ? (job.failedReason ?? null) : null,
            started_at: job.processedOn
              ? new Date(job.processedOn).toISOString()
              : null,
            finished_at: job.finishedOn
              ? new Date(job.finishedOn).toISOString()
              : null,
          };
        },
      },
    );
  });
