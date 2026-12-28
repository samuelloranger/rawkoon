import { randomBytes, timingSafeEqual } from "node:crypto";
import { db } from "@rawkoon/api/db/kysely";
import { decrypt, encrypt } from "@rawkoon/api/services/crypto";

/** 32 random bytes, base64url — safe to paste into a shell command unquoted. */
export function generateHookToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Constant-time token comparison.
 *
 * The length check is deliberately not constant-time: `timingSafeEqual` throws
 * on mismatched buffer lengths, and a token's length is not a secret.
 */
export function tokensMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const readStoredToken = async (): Promise<string | null> => {
  const settings = await db
    .selectFrom("media_settings")
    .select("download_hook_token")
    .where("id", "=", 1)
    .executeTakeFirst();
  const stored = settings?.download_hook_token;
  if (!stored) return null;
  try {
    return decrypt(stored);
  } catch (error) {
    // Same posture as downloadClient/config.ts: an undecryptable secret means
    // "unconfigured", not "crash". A rotation re-establishes it.
    console.error(
      `[download-hook] failed to decrypt hook token — treating as unconfigured until rotated: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return null;
  }
};

const persistToken = async (plaintext: string): Promise<void> => {
  // upsert, not update: nothing seeds media_settings row 1 — no migration
  // inserts it — so on a fresh install an `update` finds no row before the user
  // has ever saved settings. Matches indexerManager/factory.ts:18.
  const downloadHookToken = encrypt(plaintext);
  const now = new Date();
  await db
    .insertInto("media_settings")
    .values({ id: 1, download_hook_token: downloadHookToken, updated_at: now })
    .onConflict((oc) =>
      oc.column("id").doUpdateSet({
        download_hook_token: downloadHookToken,
        updated_at: now,
      }),
    )
    .execute();
};

/** The current token, creating and persisting one on first use. */
export async function getOrCreateHookToken(): Promise<string> {
  const existing = await readStoredToken();
  if (existing) return existing;
  const token = generateHookToken();
  await persistToken(token);
  return token;
}

/** Replace the token. Callers must re-run client auto-configuration after this. */
export async function rotateHookToken(): Promise<string> {
  const token = generateHookToken();
  await persistToken(token);
  return token;
}

/** False when no token is configured or none was provided. */
export async function verifyHookToken(
  provided: string | null,
): Promise<boolean> {
  if (!provided) return false;
  const expected = await readStoredToken();
  if (!expected) return false;
  return tokensMatch(provided, expected);
}
