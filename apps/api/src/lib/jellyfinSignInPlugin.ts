import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import {
  authenticateJellyfinUser,
  getJellyfinConfig,
  JellyfinUnreachableError,
} from "@rawkoon/api/services/jellyfin/jellyfinUsers";
import type { AppUser } from "@rawkoon/api/services/account/users";
import { resolveOrCreateJellyfinRawkoonUser } from "@rawkoon/api/services/jellyfin/jellyfinSignIn";

export const jellyfinSignInBody = z.object({
  username: z.string().min(1).max(256),
  password: z.string().min(1).max(1024),
});

/** The user fields better-auth knows; it copies whatever it gets into a readable cookie. */
const sessionUser = (user: AppUser) => ({
  id: user.id,
  name: user.name,
  email: user.email,
  emailVerified: user.emailVerified,
  image: user.avatarUrl,
  createdAt: user.createdAt ?? user.updatedAt,
  updatedAt: user.updatedAt,
  firstName: user.firstName,
  lastName: user.lastName,
  isAdmin: user.isAdmin,
  locale: user.locale,
});

/**
 * `POST /sign-in/jellyfin`: checks a username and password with the configured
 * Jellyfin server and opens a normal better-auth session for the linked user.
 * Clients read the outcome from the status code (404 off, 401 bad credentials,
 * 403 no access, 502 Jellyfin unreachable).
 */
export const jellyfinSignIn = () =>
  ({
    id: "jellyfin-sign-in",
    endpoints: {
      signInJellyfin: createAuthEndpoint(
        "/sign-in/jellyfin",
        { method: "POST", body: jellyfinSignInBody },
        async (ctx) => {
          const config = await getJellyfinConfig();
          if (!config?.sign_in_enabled) {
            throw new APIError("NOT_FOUND", {
              message: "Jellyfin sign-in is not enabled",
            });
          }

          let jellyfinUser;
          try {
            jellyfinUser = await authenticateJellyfinUser(
              config,
              ctx.body.username,
              ctx.body.password,
            );
          } catch (error) {
            if (!(error instanceof JellyfinUnreachableError)) throw error;
            console.error("[jellyfin-sign-in] Jellyfin unreachable:", error);
            throw new APIError("BAD_GATEWAY", {
              message: "Can't reach Jellyfin",
            });
          }
          if (!jellyfinUser) {
            throw new APIError("UNAUTHORIZED", {
              message: "Invalid username or password",
            });
          }

          const resolution = await resolveOrCreateJellyfinRawkoonUser(
            jellyfinUser,
            config,
          );
          if (resolution.status === "no_access") {
            throw new APIError("FORBIDDEN", {
              message: "This Jellyfin account can't sign in to Rawkoon",
            });
          }
          const { user } = resolution;

          const session = await ctx.context.internalAdapter.createSession(
            user.id,
            false,
          );
          if (!session) {
            throw new APIError("UNAUTHORIZED", {
              message: "Failed to create session",
            });
          }
          await setSessionCookie(ctx, {
            session,
            user: sessionUser(user),
          });
          await touch(db, "users")
            .set({ last_login: new Date() })
            .where("id", "=", user.id)
            .execute()
            .catch(() => {
              // Non-fatal: the session already exists.
            });

          return ctx.json({
            redirect: false,
            token: session.token,
            url: undefined,
            user: {
              id: user.id,
              email: user.email,
              name: user.name,
              image: user.avatarUrl,
            },
          });
        },
      ),
    },
  }) satisfies BetterAuthPlugin;
