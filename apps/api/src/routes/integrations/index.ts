import { Hono } from "hono";
import { notFound } from "@rawkoon/api/errors";
import { type Env, honoOnError } from "@rawkoon/api/honoEnv";
import { requireAdmin } from "@rawkoon/api/middleware/hono/auth";
import { tmdbIntegrationRoutes } from "./tmdb";
import { fanartIntegrationRoutes } from "./fanart";
import { downloadClientIntegrationRoutes } from "./downloadClient";
import { jellyfinIntegrationRoutes } from "./jellyfin";
import { prowlarrIntegrationRoutes } from "./prowlarr";
import { jackettIntegrationRoutes } from "./jackett";
import { oidcIntegrationRoutes } from "./oidc";
import { aiProviderIntegrationRoutes } from "./ai-provider";
import { googleBooksIntegrationRoutes } from "./googlebooks";
import { nytBooksIntegrationRoutes } from "./nyt";
import { audnexusIntegrationRoutes } from "./audnexus";
import { seerrIntegrationRoutes } from "./seerr";

// Mounted at /api/integrations by the edge.
// Every integration is admin-only, so one requireAdmin here propagates to all
// merged children. oidc carries its own /oidc segment.
export const integrationsRoutes = new Hono<Env>()
  .use("*", requireAdmin)
  .route("/", tmdbIntegrationRoutes)
  .route("/", fanartIntegrationRoutes)
  .route("/", downloadClientIntegrationRoutes)
  .route("/", jellyfinIntegrationRoutes)
  .route("/", prowlarrIntegrationRoutes)
  .route("/", jackettIntegrationRoutes)
  .route("/oidc", oidcIntegrationRoutes)
  .route("/", aiProviderIntegrationRoutes)
  .route("/", googleBooksIntegrationRoutes)
  .route("/", nytBooksIntegrationRoutes)
  .route("/", audnexusIntegrationRoutes)
  .route("/", seerrIntegrationRoutes)
  .notFound(() => notFound("Not found"))
  .onError(honoOnError);
