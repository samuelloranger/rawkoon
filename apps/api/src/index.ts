// First, so nothing logs before the console redacts.
import "@rawkoon/api/utils/redactLogs";
import { Hono } from "hono";
import { cors } from "hono/cors";

import { loadConfig } from "@rawkoon/api/config";
import { normalizeAuthRateLimit, notFound, ok } from "@rawkoon/api/errors";
import { type Env, honoOnError } from "@rawkoon/api/honoEnv";

import { registerStaticRoutes } from "./staticRoutes";
import { checkAndNotifyVersionChange } from "./services/versionService";
import { auth as betterAuthInstance } from "@rawkoon/api/lib/auth";
import {
  protectedAuthRoutes,
  publicAuthRoutes,
  ssoProvidersRoute,
  mobileAuthRoutes,
} from "./auth";
import { jellyfinSessionRoutes } from "./routes/jellyfin";
import { profileRoutes } from "./routes/profile";
import { tvRoutes } from "./routes/tv";
import { downloadClientHookRoutes } from "./routes/integrations/downloadClient/hookRoutes";
import { adminRoutes } from "./routes/admin";
import { calendarRoutes } from "./routes/calendar";
import { dashboardRoutes } from "./routes/dashboard";
import { libraryRoutes } from "./routes/library";
import { transcodeRoutes } from "./routes/transcode";
import { clipsRoutes } from "./routes/clips";
import {
  bookRoutes,
  bookQualityProfileRoutes,
  authorRoutes,
} from "./routes/books";
import { qualityProfilesRoutes } from "./routes/quality-profiles";
import { customFormatsRoutes } from "./routes/custom-formats";
import { mediasRoutes } from "./routes/medias";
import { downloadsRoutes } from "./routes/downloads";
import { requestRoutes } from "./routes/requests";
import { notificationsRoutes } from "./routes/notifications";
import { integrationsRoutes } from "./routes/integrations";
import { labbyRoutes } from "./routes/labby";
import { exportRoutes } from "./routes/export";
import { releasesRoutes } from "./routes/releases";
import { searchRoutes } from "./routes/search";
import { shelfRoutes } from "./routes/shelves";
import { shelfCoverRoutes } from "./routes/shelves/covers";
import { settingsRoutes } from "./routes/settings";
import { systemRoutes } from "./routes/system";
import { usersRoutes } from "./routes/users";
import { mcpRoutes } from "./routes/mcp";
import { setMcpDispatcher } from "./routes/mcp/dispatcher";
import {
  globalRateLimit,
  jellyfinUsernameRateLimit,
  strictAuthRateLimit,
} from "./middleware/hono/rateLimit";
import { requestTiming } from "./middleware/hono/requestTiming";
import { getCorsOrigins } from "@rawkoon/api/config";
import { compressJson } from "@rawkoon/api/middleware/hono/compressJson";
import { conditionalGet } from "@rawkoon/api/middleware/hono/conditionalGet";
import {
  closeAllWorkers,
  initWorkers,
  setupScheduledJobs,
} from "./services/queueService";
import { startResourceSampler } from "./services/perf/perfStore";
import { checkHealth } from "./services/healthCheck";
import { startDownloadProgressBroadcaster } from "./workers/downloadProgressBroadcaster";

// strict:false: a trailing slash matches (`/api/x/` == `/api/x`).
export const app = new Hono<Env>({ strict: false });

const corsOrigins = getCorsOrigins();
app.use(
  "*",
  cors({
    // A lone "*" keeps its old meaning (any origin); a list is an allowlist.
    origin:
      corsOrigins.length === 1 && corsOrigins[0] === "*" ? "*" : corsOrigins,
    credentials: true,
  }),
);
app.use("*", requestTiming);

if (loadConfig().LOG_LEVEL === "debug") {
  app.use("*", async (c, next) => {
    console.log(
      `Incoming request: ${c.req.method} ${new URL(c.req.url).pathname}`,
    );
    await next();
  });
}

// Before all routes so it wraps them; only 200 JSON is rewritten (401/403/429 untouched).
app.use("/api/*", compressJson);
app.use("/api/*", conditionalGet);

app.onError(honoOnError);
app.notFound(() => notFound("Not found"));

app.use("*", strictAuthRateLimit);
app.use("*", jellyfinUsernameRateLimit);

// Registered before the /api/auth/* catch-all so Hono doesn't swallow them.
app.route("/", publicAuthRoutes);
app.route("/", ssoProvidersRoute);
app.route("/", mobileAuthRoutes);
app.route("/", jellyfinSessionRoutes);
app.route("/", protectedAuthRoutes);
app.all("/api/auth/*", async (c) =>
  normalizeAuthRateLimit(await betterAuthInstance.handler(c.req.raw)),
);
app.route("/api/download-client", downloadClientHookRoutes);

app.use("*", globalRateLimit);

app
  .route("/api/calendar", calendarRoutes)
  .route("/api/dashboard", dashboardRoutes)
  .route("/api/users", usersRoutes)
  .route("/api/profile", profileRoutes)
  .route("/api/notifications", notificationsRoutes)
  .route("/api/labby", labbyRoutes)
  .route("/api/export", exportRoutes)
  .route("/api/releases", releasesRoutes)
  .route("/api/settings", settingsRoutes)
  .route("/api/admin", adminRoutes)
  .route("/api/integrations", integrationsRoutes)
  .route("/api/library", libraryRoutes)
  .route("/api/transcode", transcodeRoutes)
  .route("/api/clips", clipsRoutes)
  .route("/api/books", bookRoutes)
  .route("/api/book-quality-profiles", bookQualityProfileRoutes)
  .route("/api/authors", authorRoutes)
  .route("/api/quality-profiles", qualityProfilesRoutes)
  .route("/api/custom-formats", customFormatsRoutes)
  .route("/api/medias", mediasRoutes)
  .route("/api/downloads", downloadsRoutes)
  .route("/api/requests", requestRoutes)
  .route("/api/tv", tvRoutes)
  .route("/api/search", searchRoutes)
  .route("/api/shelves/covers", shelfCoverRoutes)
  .route("/api/shelves", shelfRoutes)
  .route("/api/system", systemRoutes)
  .route("/api/mcp", mcpRoutes);

// MCP tools re-dispatch through this app in-process; injected after the routes
// because importing the app from the tool layer would be a cycle.
setMcpDispatcher((request) => app.fetch(request));

app.get("/api/health", async (c) => {
  const health = await checkHealth();
  return ok(health, health.status === "degraded" ? 503 : 200);
});

registerStaticRoutes(app);

if (import.meta.main) {
  initWorkers();

  startResourceSampler();

  setupScheduledJobs().catch((err) => {
    console.error("Failed to setup scheduled jobs:", err);
  });

  startDownloadProgressBroadcaster();

  const server = Bun.serve({
    fetch: app.fetch,
    port: Number(process.env.API_PORT || 3000),
    idleTimeout: 0,
  });
  console.log(`🔥 Hono is running at ${server.hostname}:${server.port}`);

  checkAndNotifyVersionChange().catch((err) => {
    console.error("Failed to check version change after startup:", err);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down...`);
    try {
      await closeAllWorkers();
      server.stop();
    } catch (err) {
      console.error("Shutdown error:", err);
    }
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}
