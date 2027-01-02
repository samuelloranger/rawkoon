import { Hono } from "hono";
import { notFound } from "@rawkoon/api/errors";
import { type Env, honoOnError } from "@rawkoon/api/honoEnv";
import { requireAdmin } from "@rawkoon/api/middleware/hono/auth";
import { adminJobRoutes } from "./adminJobRoutes";
import { adminLibraryHealthRoutes } from "./adminLibraryHealthRoutes";
import { adminUserRoutes } from "./adminUserRoutes";
import { adminMiscRoutes } from "./adminMiscRoutes";
import { adminDoctorRoutes } from "./adminDoctorRoutes";
import { adminBackupRoutes } from "./adminBackupRoutes";
import { adminApiKeyRoutes } from "./apiKeyRoutes";
import { sseTestRoutes } from "./sseTestRoutes";
import { adminSeerrRoutes } from "./adminSeerrRoutes";

// Mounted at /api/admin by the edge. One
// requireAdmin guard here propagates to every merged child; onError keeps an
// uncaught throw a neutral 500 (some job routes throw).
export const adminRoutes = new Hono<Env>()
  .use("*", requireAdmin)
  .route("/", adminJobRoutes)
  .route("/", adminLibraryHealthRoutes)
  .route("/", adminDoctorRoutes)
  .route("/", adminUserRoutes)
  .route("/", adminBackupRoutes)
  .route("/", adminApiKeyRoutes)
  .route("/", adminMiscRoutes)
  .route("/", sseTestRoutes)
  .route("/", adminSeerrRoutes)
  .notFound(() => notFound("Not found"))
  .onError(honoOnError);
