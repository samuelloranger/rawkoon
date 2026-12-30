import { betterAuth, type Auth } from "better-auth";
import { bearer, deviceAuthorization, genericOAuth } from "better-auth/plugins";
import { apiKey } from "@better-auth/api-key";
import { passkey } from "@better-auth/passkey";
import { emptyLists } from "@rawkoon/api/db/createKysely";
import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { getBaseUrl, getCorsOrigins, loadConfig } from "@rawkoon/api/config";
import { decrypt } from "@rawkoon/api/services/crypto";
import { countUsers } from "@rawkoon/api/services/account/users";
import { listEnabledOidcProviders } from "@rawkoon/api/services/oidc/oidcProviders";
import { hashPassword, verifyPassword } from "@rawkoon/api/utils/password";
import { resolveFirstSignup } from "@rawkoon/api/lib/firstSignup";
import { jellyfinSignIn } from "@rawkoon/api/lib/jellyfinSignInPlugin";
import { sessionProviderId } from "@rawkoon/api/lib/sessionProvider";

const config = loadConfig();

/** Maps better-auth field names to our snake_case columns. */
const columns = <F extends string>(...fields: F[]) =>
  Object.fromEntries(
    fields.map((f) => [f, f.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)]),
  ) as Record<F, string>;

const TV_CLIENT_IDS = new Set(["rawkoon-tv"]);
const authSecret = config.BETTER_AUTH_SECRET || config.SECRET_KEY;
if (
  !authSecret ||
  authSecret.length < 32 ||
  authSecret === "generate-a-random-secret-here"
) {
  console.error(
    "[rawkoon] Auth secret is invalid or not set. Generate one with:\n" +
      "  openssl rand -base64 32\n" +
      "and add it to your .env file as BETTER_AUTH_SECRET or SECRET_KEY.",
  );
  process.exit(1);
}

type OidcConfig = {
  providerId: string;
  clientId: string;
  clientSecret: string;
  discoveryUrl: string;
  scopes: string[];
  pkce: true;
  disableSignUp: true;
  mapProfileToUser: (profile: Record<string, unknown>) => {
    name: string;
  };
};

function mapProfileToUser(profile: Record<string, unknown>) {
  const name = typeof profile.name === "string" ? profile.name : "";
  const firstName =
    typeof profile.given_name === "string"
      ? profile.given_name
      : name.split(" ")[0] || "";
  const lastName =
    typeof profile.family_name === "string"
      ? profile.family_name
      : name.split(" ").slice(1).join(" ");
  return {
    name: name || [firstName, lastName].filter(Boolean).join(" "),
  };
}

async function loadOidcProviders(): Promise<OidcConfig[]> {
  try {
    const providers = await listEnabledOidcProviders();
    return providers
      .map((p) => {
        let clientSecret = "";
        if (p.clientSecret) {
          try {
            clientSecret = decrypt(p.clientSecret);
          } catch (error) {
            // Fail closed per-provider: SECRET_KEY likely changed. Skip this
            // provider (don't take down the others) and surface the reason.
            console.error(
              `[auth] failed to decrypt client secret for OIDC provider "${p.slug}" — skipping it until re-saved: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
            return null;
          }
        }
        if (!clientSecret) return null;
        return {
          providerId: p.slug,
          clientId: p.clientId,
          clientSecret,
          discoveryUrl: p.discoveryUrl,
          scopes: ["openid", "email", "profile"],
          pkce: true as const,
          disableSignUp: true as const,
          mapProfileToUser,
        };
      })
      .filter((c): c is OidcConfig => c !== null);
  } catch (error) {
    console.error("[auth] Failed to load OIDC providers:", error);
    return [];
  }
}

const oidcProviderConfigs: OidcConfig[] = await loadOidcProviders();

export function refreshOidcProviders(): void {
  loadOidcProviders()
    .then((configs) => {
      oidcProviderConfigs.length = 0;
      oidcProviderConfigs.push(...configs);
    })
    .catch((err) => {
      console.error("[auth] Failed to refresh OIDC providers:", err);
    });
}

const baseURL = getBaseUrl();

export const auth = betterAuth({
  appName: "Rawkoon",
  baseURL,
  secret: authSecret,
  // better-auth maps its own field names to columns, see `columns` above.
  database: {
    db: db.withoutPlugins().withPlugin(emptyLists),
    type: "postgres",
    transaction: true,
  },
  user: {
    modelName: "users",
    fields: {
      ...columns("emailVerified", "createdAt", "updatedAt"),
      image: "avatar_url",
    },
    additionalFields: {
      firstName: {
        input: false,
        type: "string",
        required: false,
        fieldName: "first_name",
      },
      lastName: {
        input: false,
        type: "string",
        required: false,
        fieldName: "last_name",
      },
      isAdmin: {
        input: false,
        type: "boolean",
        required: false,
        fieldName: "is_admin",
      },
      locale: {
        input: false,
        type: "string",
        required: false,
        fieldName: "locale",
      },
    },
  },
  session: {
    modelName: "ba_sessions",
    fields: columns(
      "expiresAt",
      "createdAt",
      "updatedAt",
      "ipAddress",
      "userAgent",
      "userId",
    ),
    expiresIn: 30 * 24 * 60 * 60,
    updateAge: 24 * 60 * 60,
    // No cookieCache: it would let a revoked session pass until the cache expired.
  },
  account: {
    modelName: "ba_accounts",
    fields: columns(
      "accountId",
      "providerId",
      "userId",
      "accessToken",
      "refreshToken",
      "idToken",
      "accessTokenExpiresAt",
      "refreshTokenExpiresAt",
      "createdAt",
      "updatedAt",
    ),
    accountLinking: {
      // No email verification transport exists, so User.emailVerified never
      // becomes true and would block OIDC linking forever. Safe to ignore
      // here: there is no public registration to squat an email through.
      // `trustedProviders` stays unset on purpose — see PR #44.
      requireLocalEmailVerified: false,
    },
  },
  verification: {
    modelName: "ba_verifications",
    fields: columns("expiresAt", "createdAt", "updatedAt"),
  },
  emailAndPassword: {
    enabled: true,
    // Sign-up stays reachable but is gated by the user.create hook below: only
    // the first account (empty database) is allowed through, and it becomes the
    // administrator. Every later sign-up is rejected there.
    disableSignUp: false,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      // Never log the reset URL/token outside local development: it grants
      // account takeover to anyone with log access (token valid for 1h). A real
      // deployment should deliver this via an email/notification transport.
      if (config.NODE_ENV === "development") {
        console.log(
          `[auth] Password reset requested for ${user.email}. URL: ${url}`,
        );
      } else {
        console.warn(
          `[auth] Password reset requested for ${user.email}, but no delivery ` +
            `transport is configured; the reset link was not sent.`,
        );
      }
    },
    resetPasswordTokenExpiresIn: 60 * 60,
    password: {
      hash: hashPassword,
      verify: ({ hash, password }) => verifyPassword(password, hash),
    },
  },
  plugins: [
    bearer(),
    apiKey({
      // App-level service tokens (e.g. Labby). Default x-api-key header.
      schema: {
        apikey: {
          modelName: "ba_api_keys",
          fields: columns(
            "configId",
            "referenceId",
            "refillInterval",
            "refillAmount",
            "lastRefillAt",
            "rateLimitEnabled",
            "rateLimitTimeWindow",
            "rateLimitMax",
            "requestCount",
            "lastRequest",
            "expiresAt",
            "createdAt",
            "updatedAt",
          ),
        },
      },
      rateLimit: {
        enabled: false,
      },
    }),
    passkey({
      rpID: process.env.WEBAUTHN_RP_ID || new URL(baseURL).hostname,
      rpName: process.env.WEBAUTHN_RP_NAME || "Rawkoon",
      origin: baseURL,
      schema: {
        passkey: {
          modelName: "ba_passkeys",
          fields: {
            ...columns(
              "publicKey",
              "userId",
              "deviceType",
              "backedUp",
              "createdAt",
            ),
            credentialID: "credential_id",
          },
        },
      },
    }),
    genericOAuth({ config: oidcProviderConfigs }),
    jellyfinSignIn(),
    // TV sign-in: the TV shows a code, a signed-in user approves it on /device.
    deviceAuthorization({
      expiresIn: "10m",
      interval: "5s",
      verificationUri: `${baseURL}/device`,
      validateClient: (clientId) => TV_CLIENT_IDS.has(clientId),
      schema: {
        deviceCode: {
          modelName: "ba_device_codes",
          fields: columns(
            "deviceCode",
            "userCode",
            "userId",
            "expiresAt",
            "lastPolledAt",
            "pollingInterval",
            "clientId",
          ),
        },
      },
    }),
  ],
  // Profile edits go through /api/profile; keys are minted via /api/admin/api-keys.
  disabledPaths: [
    "/update-user",
    "/api-key/create",
    "/api-key/update",
    "/api-key/delete",
    "/api-key/get",
    "/api-key/list",
  ],
  trustedOrigins: [...getCorsOrigins(), baseURL],
  databaseHooks: {
    user: {
      create: {
        // First account through better-auth becomes admin; later public
        // sign-ups are rejected. Admin-created users use a direct write
        // (adminUserRoutes) and never reach this hook.
        before: async (user, ctx) => {
          // Sign-up runs in a transaction: count on its connection, or parallel sign-ups exhaust the pool.
          const existingUserCount = ctx
            ? await ctx.context.internalAdapter.countTotalUsers()
            : await countUsers();
          return resolveFirstSignup(user, existingUserCount);
        },
      },
    },
    account: {
      create: {
        // Better Auth stores the credential password on the account row; the
        // app mirrors it in User.passwordHash (read by the profile password
        // change route). Backfill it when a credential account is created via
        // sign-up. Admin-created users write both columns directly and never
        // reach this hook.
        after: async (account) => {
          if (account.providerId !== "credential" || !account.password) return;
          await touch(db, "users")
            .set({ passwordHash: account.password })
            .where("id", "=", account.userId)
            .returning("id")
            .executeTakeFirstOrThrow()
            .catch((err) => {
              console.error(
                "[auth] failed to backfill User.passwordHash after sign-up:",
                err,
              );
            });
        },
      },
    },
    session: {
      create: {
        after: async (session, ctx) => {
          // Every sign-in method creates a session; record Last Login here
          // so password, passkey and OIDC count, not just Jellyfin.
          await touch(db, "users")
            .set({ lastLogin: new Date() })
            .where("id", "=", session.userId)
            .execute()
            .catch(() => {
              // Non-fatal: the session already exists.
            });
          if (!ctx?.path) return;
          const providerId = sessionProviderId(
            ctx.path,
            (ctx as { params?: { id?: string } }).params,
          );
          if (providerId) {
            await touch(db, "baSessions")
              .set({ providerId })
              .where("id", "=", session.id)
              .execute()
              .catch(() => {
                // Non-fatal: session exists, provider tracking is best-effort
              });
          }
        },
      },
    },
  },
  advanced: {
    database: {
      // "uuid" would leave ids to the database, and these columns have no default.
      generateId: () => crypto.randomUUID(),
    },
  },
}) as unknown as Auth;
