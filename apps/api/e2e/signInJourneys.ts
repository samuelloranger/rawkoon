import { db } from "@rawkoon/api/db/client";
import type { Result } from "./assert";
import type { Context } from "./context";
import { hashPassword } from "@rawkoon/api/utils/password";
import { request } from "./httpClient";

const PASSWORD = "Password123!";

// The sweep only sees status codes, so an account that is created but can never sign in passes it.
export async function checkSignInJourneys(ctx: Context): Promise<Result[]> {
  return [
    await journey("added user", () => addedUserSignsIn(ctx)),
    await journey("invited user", () => invitedUserSignsIn(ctx)),
    await journey("repaired user", () => repairedUserSignsIn(ctx)),
    await journey("reset user", () => staleRowIsDropped(ctx)),
  ];
}

async function journey(
  name: string,
  run: () => Promise<string>,
): Promise<Result> {
  const start = performance.now();
  const outcome = await run().then(
    (detail) => ({ ok: true, detail }),
    (err) => ({ ok: false, detail: String(err) }),
  );
  return {
    // Named apart from the swept routes: diff.ts keys results by method and path.
    route: { method: "POST", path: `/api/auth/sign-in/email (${name})` },
    kind: "positive",
    ...outcome,
    ms: performance.now() - start,
  };
}

function expectThat(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

async function signInStatus(
  email: string,
  password = PASSWORD,
): Promise<number> {
  const res = await request("POST", "/api/auth/sign-in/email", {
    body: { email, password },
  });
  return res.status;
}

async function addUser(ctx: Context, email: string): Promise<string> {
  const res = await request("POST", "/api/admin/users", {
    cookie: ctx.cookies.admin,
    body: { email, password: PASSWORD },
  });
  expectThat(res.status === 201, `add user returned ${res.status}`);
  return (res.json as { user: { id: string } }).user.id;
}

async function addedUserSignsIn(ctx: Context): Promise<string> {
  const email = "journey-added@e2e.test";
  await addUser(ctx, email);
  const status = await signInStatus(email);
  expectThat(status === 200, `added user sign-in returned ${status}`);
  return "added user signs in";
}

async function invitedUserSignsIn(ctx: Context): Promise<string> {
  const email = "journey-invited@e2e.test";
  const invited = await request("POST", "/api/admin/invitations", {
    cookie: ctx.cookies.admin,
    body: { email },
  });
  expectThat(invited.status === 201, `invite returned ${invited.status}`);
  const accepted = await request("POST", "/api/auth/accept-invitation", {
    body: {
      token: (invited.json as { token: string }).token,
      password: PASSWORD,
    },
  });
  expectThat(accepted.status === 201, `accept returned ${accepted.status}`);
  expectThat(
    Boolean(
      accepted.headers.get("set-cookie")?.includes("better-auth.session_token"),
    ),
    "accepting the invitation set no session cookie",
  );
  const status = await signInStatus(email);
  expectThat(status === 200, `invited user sign-in returned ${status}`);
  return "invited user is signed in and can sign in again";
}

// The two statements of prisma/migrations/20261223030000_credential_account_id, verbatim.
// Prisma 8 runs one statement per call and cannot take a SQL string, so they are inlined.
async function runRepairMigration(): Promise<void> {
  await db.execute(
    db.raw.sql`DELETE FROM "ba_accounts" AS stale
USING "ba_accounts" AS valid
WHERE stale."provider_id" = 'credential'
  AND stale."account_id" <> stale."user_id"
  AND valid."provider_id" = 'credential'
  AND valid."user_id" = stale."user_id"
  AND valid."account_id" = valid."user_id"`
      .affectedCount()
      .build(),
  );
  await db.execute(
    db.raw.sql`UPDATE "ba_accounts"
SET "account_id" = "user_id"
WHERE "provider_id" = 'credential' AND "account_id" <> "user_id"`
      .affectedCount()
      .build(),
  );
}

async function repairedUserSignsIn(ctx: Context): Promise<string> {
  const email = "journey-repaired@e2e.test";
  const userId = await addUser(ctx, email);
  await db.orm.public.BaAccount.where({
    userId,
    providerId: "credential",
  }).updateAndCount({ accountId: email });
  await db.orm.public.BaAccount.create({
    userId,
    providerId: "sso",
    accountId: "sso-subject",
  });
  const before = await signInStatus(email);
  expectThat(before === 401, `unrepaired sign-in returned ${before}`);

  await runRepairMigration();

  const after = await signInStatus(email);
  expectThat(after === 200, `repaired sign-in returned ${after}`);
  const sso = await db.orm.public.BaAccount.where({
    userId,
    providerId: "sso",
  }).first();
  expectThat(sso?.accountId === "sso-subject", "migration changed an SSO row");
  return "account keyed by email signs in after the migration";
}

async function staleRowIsDropped(ctx: Context): Promise<string> {
  const email = "journey-reset@e2e.test";
  const oldPassword = "OldPassword123!";
  const userId = await addUser(ctx, email);
  await db.orm.public.BaAccount.create({
    userId,
    providerId: "credential",
    accountId: email,
    password: await hashPassword(oldPassword),
  });

  await runRepairMigration();

  const rows = (
    await db.orm.public.BaAccount.where({ userId }).aggregate((a) => ({
      n: a.count(),
    }))
  ).n;
  expectThat(rows === 1, `${rows} credential rows left`);
  const current = await signInStatus(email);
  expectThat(current === 200, `current password returned ${current}`);
  const old = await signInStatus(email, oldPassword);
  expectThat(old === 401, `old password returned ${old}`);
  return "only the current password works after the migration";
}
