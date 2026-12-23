import { join } from "node:path";
import { prisma } from "@rawkoon/api/db";
import type { Result } from "./assert";
import type { Context } from "./context";
import { request } from "./httpClient";

const PASSWORD = "Password123!";
const REPAIR_MIGRATION = join(
  import.meta.dir,
  "../prisma/migrations/20261223030000_credential_account_id/migration.sql",
);

// The sweep only sees status codes, so an account that is created but can never sign in passes it.
export async function checkSignInJourneys(ctx: Context): Promise<Result[]> {
  return [
    await journey("/api/admin/users", () => addedUserSignsIn(ctx)),
    await journey("/api/auth/accept-invitation", () => invitedUserSignsIn(ctx)),
    await journey("/api/auth/sign-in/email", () => repairedUserSignsIn(ctx)),
  ];
}

async function journey(
  path: string,
  run: () => Promise<string>,
): Promise<Result> {
  const start = performance.now();
  const outcome = await run().then(
    (detail) => ({ ok: true, detail }),
    (err) => ({ ok: false, detail: String(err) }),
  );
  return {
    route: { method: "POST", path },
    kind: "positive",
    ...outcome,
    ms: performance.now() - start,
  };
}

function expectThat(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

async function signInStatus(email: string): Promise<number> {
  const res = await request("POST", "/api/auth/sign-in/email", {
    body: { email, password: PASSWORD },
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

async function repairedUserSignsIn(ctx: Context): Promise<string> {
  const email = "journey-repaired@e2e.test";
  const userId = await addUser(ctx, email);
  await prisma.baAccount.updateMany({
    where: { userId, providerId: "credential" },
    data: { accountId: email },
  });
  await prisma.baAccount.create({
    data: { userId, providerId: "sso", accountId: "sso-subject" },
  });
  const before = await signInStatus(email);
  expectThat(before === 401, `unrepaired sign-in returned ${before}`);

  await prisma.$executeRawUnsafe(await Bun.file(REPAIR_MIGRATION).text());

  const after = await signInStatus(email);
  expectThat(after === 200, `repaired sign-in returned ${after}`);
  const sso = await prisma.baAccount.findFirst({
    where: { userId, providerId: "sso" },
  });
  expectThat(sso?.accountId === "sso-subject", "migration changed an SSO row");
  return "account keyed by email signs in after the migration";
}
