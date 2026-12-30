import { strictInt } from "@rawkoon/api/utils/strictInt";
import { Hono } from "hono";
import { z } from "zod";
import type { TranscodeJobStatus } from "@rawkoon/shared/types";
import {
  badRequest,
  conflict,
  notFound,
  serviceUnavailable,
  ok,
  serverError,
} from "@rawkoon/api/errors";
import type { Env } from "@rawkoon/api/honoEnv";
import { requireAdmin } from "@rawkoon/api/middleware/hono/auth";
import { jsonV, paramV, dbId } from "@rawkoon/api/middleware/validate";
import { detectCapabilities } from "@rawkoon/api/services/transcode/capabilities";
import { estimateSelection } from "@rawkoon/api/services/transcode/estimateService";
import {
  buildSummary,
  cancelOrRemove,
  clearHistory,
  enqueueSelection,
  listJobs,
  moveBatchTop,
  moveJob,
  removeBatch,
  retryJob,
  updateQueueSettings,
} from "@rawkoon/api/services/transcode/queueApi";
import {
  registerLiveActivityDevice,
  removeLiveActivityDevices,
  setLiveActivityToken,
} from "@rawkoon/api/services/transcode/liveActivityDevices";
import { loadQueueSettings } from "@rawkoon/api/services/transcode/repo";
import { transcodeRepo } from "@rawkoon/api/services/transcode/repo";
import { transcodeLiveActivity } from "@rawkoon/api/services/transcode/liveActivity";
import { transcodeDispatcher } from "@rawkoon/api/services/transcode/index";
import {
  discardFailedJob,
  freeSeededSource,
  previewFreeSource,
} from "@rawkoon/api/services/transcode/jobCleanup";
import {
  enqueueBodySchema,
  estimateBodySchema,
  moveBodySchema,
  queueSettingsPatchSchema,
} from "@rawkoon/api/services/transcode/settingsSchema";

const STATUSES = new Set<TranscodeJobStatus>([
  "queued",
  "running",
  "done",
  "failed",
  "cancelled",
]);

const liveToken = z.string().regex(/^[0-9a-fA-F]{64,512}$/);
const installation = z.string().uuid();
// Batch ids are Postgres UUIDs; anything else would fail the cast as a 500.
const batchParam = z.object({ batchId: z.string().uuid() });

function idParam(raw: string): number | null {
  const n = strictInt(raw);
  return Number.isNaN(n) ? null : n;
}

/**
 * GET /capabilities · POST /estimate · POST|GET /jobs · DELETE /jobs/:id
 * POST /jobs/:id/move · POST /jobs/:id/retry · DELETE /batches/:id · POST /batches/:id/move
 * DELETE /history · GET|PATCH /settings · GET /summary
 */
export const transcodeRoutes = new Hono<Env>()
  .use("*", requireAdmin)

  .post(
    "/live-activity/register",
    jsonV(
      z.object({
        installation_id: installation,
        start_token: liveToken,
      }),
    ),
    async (c) => {
      const user = c.get("user");
      const { installation_id, start_token } = c.req.valid("json");
      await registerLiveActivityDevice(installation_id, user.id, start_token);
      const job = (await transcodeRepo.runningJobs())[0];
      if (job)
        void transcodeLiveActivity
          .startForInstallation(installation_id, job)
          .catch((error) =>
            console.warn("[transcode] Live Activity registration:", error),
          );
      return ok({ registered: true });
    },
  )

  .post(
    "/live-activity/token",
    jsonV(
      z.object({
        installation_id: installation,
        job_id: dbId,
        activity_token: liveToken,
      }),
    ),
    async (c) => {
      const user = c.get("user");
      const { installation_id, job_id, activity_token } = c.req.valid("json");
      const matched = await setLiveActivityToken(
        installation_id,
        user.id,
        job_id,
        activity_token,
      );
      // 409 tells the phone to end an activity the server no longer tracks.
      if (!matched) return conflict("Activity is not current for this device");
      const job = (await transcodeRepo.runningJobs()).find(
        (candidate) => candidate.id === job_id,
      );
      if (job) {
        const step =
          job.step === "encode" ||
          job.step === "validate" ||
          job.step === "replace" ||
          job.step === "rescan"
            ? job.step
            : "preflight";
        void transcodeLiveActivity
          .update(job, step, transcodeDispatcher.live(job.id))
          .catch((error) =>
            console.warn("[transcode] Live Activity update:", error),
          );
      }
      return ok({ registered: true });
    },
  )

  .delete("/live-activity/devices/:installationId", async (c) => {
    await removeLiveActivityDevices(
      c.req.param("installationId"),
      c.get("user").id,
    );
    return ok({ removed: true });
  })

  .get("/capabilities", async () => {
    const c = await detectCapabilities();
    return ok({
      combos: c.combos,
      device_label: c.deviceLabel,
      vaapi_unavailable_reason: c.vaapiUnavailableReason,
    });
  })

  .post("/estimate", jsonV(estimateBodySchema), async (c) => {
    const b = c.req.valid("json");
    try {
      return ok(
        await estimateSelection(b.selection, b.settings, b.refine === true),
      );
    } catch (e) {
      console.error("[transcode] estimate failed:", e);
      return serverError("Estimate failed");
    }
  })

  .post("/jobs", jsonV(enqueueBodySchema), async (c) => {
    const b = c.req.valid("json");
    return ok(await enqueueSelection(b.selection, b.settings));
  })

  .get("/jobs", async (c) => {
    const raw = (c.req.query("status") ?? "queued,running").split(",");
    const statuses = raw.filter((s): s is TranscodeJobStatus =>
      STATUSES.has(s as TranscodeJobStatus),
    );
    if (!statuses.length) return badRequest("Invalid status filter");
    const since = c.req.query("since");
    return ok({
      jobs: await listJobs(statuses, since ? new Date(since) : undefined),
    });
  })

  .delete("/jobs/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    if (!id) return badRequest("Invalid job id");
    const r = await cancelOrRemove(id);
    if (r === "not_found") return notFound("Job not found");
    if (r === "finished") return badRequest("Job already finished");
    return ok({ result: r });
  })

  .post("/jobs/:id/move", jsonV(moveBodySchema), async (c) => {
    const id = idParam(c.req.param("id"));
    if (!id) return badRequest("Invalid job id");
    return (await moveJob(id, c.req.valid("json")))
      ? ok({ moved: true })
      : notFound("Queued job not found");
  })

  .get("/jobs/:id/free-source", async (c) => {
    const id = idParam(c.req.param("id"));
    if (!id) return badRequest("Invalid job id");
    const r = await previewFreeSource(id);
    if (r.status === "not_found") return notFound("Job not found");
    if (r.status === "not_done")
      return badRequest("Only a finished re-encode can free its source");
    return ok({ torrents: r.torrents, private_unmet: r.privateUnmet });
  })

  .post("/jobs/:id/free-source", async (c) => {
    const id = idParam(c.req.param("id"));
    if (!id) return badRequest("Invalid job id");
    const r = await freeSeededSource(id);
    if (r.status === "not_found") return notFound("Job not found");
    if (r.status === "unavailable")
      return serviceUnavailable("Download client is unreachable");
    if (r.status === "not_done")
      return badRequest("Only a finished re-encode can free its source");
    return ok({
      torrents: r.torrents,
      freed_bytes: r.freedBytes,
      skipped: r.skipped,
    });
  })

  .post("/jobs/:id/retry", async (c) => {
    const id = idParam(c.req.param("id"));
    if (!id) return badRequest("Invalid job id");
    return (await retryJob(id))
      ? ok({ retried: true })
      : notFound("Failed or cancelled job not found");
  })

  .delete("/batches/:batchId", paramV(batchParam), async (c) =>
    ok({ removed: await removeBatch(c.req.valid("param").batchId) }),
  )

  .post(
    "/batches/:batchId/move",
    paramV(batchParam),
    jsonV(z.object({ top: z.literal(true) })),
    async (c) =>
      ok({ moved: await moveBatchTop(c.req.valid("param").batchId) }),
  )

  .delete("/history/:id", async (c) => {
    const id = idParam(c.req.param("id"));
    if (!id) return badRequest("Invalid job id");
    const r = await discardFailedJob(id);
    if (r.status === "not_found") return notFound("Job not found");
    if (r.status === "not_failed")
      return badRequest("Only a failed or cancelled re-encode can be deleted");
    if (r.status === "busy")
      return conflict("Another job is encoding this file right now");
    return ok({ freed_bytes: r.freedBytes });
  })

  .delete("/history", async () => ok({ removed: await clearHistory() }))

  .get("/settings", async () => ok(await loadQueueSettings()))

  .patch("/settings", jsonV(queueSettingsPatchSchema), async (c) =>
    ok(await updateQueueSettings(c.req.valid("json"))),
  )

  .get("/summary", async () => ok(await buildSummary()));
