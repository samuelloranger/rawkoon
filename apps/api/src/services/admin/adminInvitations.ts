import { isUniqueViolation } from "@rawkoon/api/db/errors";
import { db } from "@rawkoon/api/db/kysely";
import { camelRow } from "@rawkoon/api/db/rows";
import {
  generateOpaqueToken,
  hashOpaqueToken,
} from "@rawkoon/api/utils/tokens";

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type CreateInvitationInput = {
  email: string;
  isAdmin?: boolean;
  locale?: string;
  invitedBy: string;
};

export type CreateInvitationResult =
  | { kind: "user_exists" }
  | { kind: "pending_exists" }
  | {
      kind: "created";
      token: string;
      invitation: Awaited<ReturnType<typeof insertInvitation>>;
    };

function insertInvitation(values: {
  email: string;
  token: string;
  expiresAt: Date;
  invitedBy: string;
  locale: string;
  isAdmin: boolean;
}) {
  return db
    .insertInto("invitations")
    .values({
      email: values.email,
      token: values.token,
      status: "pending",
      expires_at: values.expiresAt,
      invited_by: values.invitedBy,
      locale: values.locale,
      is_admin: values.isAdmin,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
    .then(camelRow);
}

export async function createInvitation(
  input: CreateInvitationInput,
): Promise<CreateInvitationResult> {
  const existingUser = await db
    .selectFrom("users")
    .select("id")
    .where("email", "=", input.email)
    .limit(1)
    .executeTakeFirst();
  if (existingUser) return { kind: "user_exists" };

  const existingInvitation = await db
    .selectFrom("invitations")
    .select("id")
    .where("email", "=", input.email)
    .where("status", "=", "pending")
    .where("expires_at", ">", new Date())
    .limit(1)
    .executeTakeFirst();
  if (existingInvitation) return { kind: "pending_exists" };

  const token = generateOpaqueToken();
  const locale = (input.locale || "en").trim().slice(0, 10);
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);

  try {
    const invitation = await insertInvitation({
      email: input.email,
      token: hashOpaqueToken(token),
      expiresAt,
      invitedBy: input.invitedBy,
      locale,
      isAdmin: input.isAdmin || false,
    });
    return { kind: "created", token, invitation };
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { kind: "pending_exists" };
    }
    throw error;
  }
}

export async function listInvitations() {
  const rows = await db
    .selectFrom("invitations")
    .selectAll()
    .orderBy("created_at", "desc")
    .execute();
  const inviterIds = [...new Set(rows.flatMap((row) => row.invited_by ?? []))];
  const inviters = inviterIds.length
    ? await db
        .selectFrom("users")
        .select([
          "id",
          "name",
          "email",
          "first_name as firstName",
          "last_name as lastName",
        ])
        .where("id", "in", inviterIds)
        .execute()
    : [];
  // The inviter's id keys the lookup only; Prisma's select never returned it.
  const byId = new Map(inviters.map(({ id, ...user }) => [id, user]));
  return rows.map((row) => ({
    ...camelRow(row),
    inviter: (row.invited_by && byId.get(row.invited_by)) || null,
  }));
}

export type PendingInvitationChange =
  | { kind: "not_found" }
  | { kind: "not_pending" }
  // The row stopped being pending between the read and the guarded update.
  | { kind: "raced" };

async function findInvitationStatus(id: number) {
  return db
    .selectFrom("invitations")
    .select("status")
    .where("id", "=", id)
    .executeTakeFirst();
}

export async function regenerateInvitation(
  id: number,
): Promise<PendingInvitationChange | { kind: "ok"; token: string }> {
  const invitation = await findInvitationStatus(id);
  if (!invitation) return { kind: "not_found" };
  if (invitation.status !== "pending") return { kind: "not_pending" };

  const token = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);

  const result = await db
    .updateTable("invitations")
    .set({ token: hashOpaqueToken(token), expires_at: expiresAt })
    .where("id", "=", id)
    .where("status", "=", "pending")
    .executeTakeFirstOrThrow();
  if (Number(result.numUpdatedRows) === 0) return { kind: "raced" };
  return { kind: "ok", token };
}

export async function revokeInvitation(
  id: number,
): Promise<PendingInvitationChange | { kind: "ok" }> {
  const invitation = await findInvitationStatus(id);
  if (!invitation) return { kind: "not_found" };
  if (invitation.status !== "pending") return { kind: "not_pending" };

  const result = await db
    .updateTable("invitations")
    .set({ status: "revoked" })
    .where("id", "=", id)
    .where("status", "=", "pending")
    .executeTakeFirstOrThrow();
  if (Number(result.numUpdatedRows) === 0) return { kind: "raced" };
  return { kind: "ok" };
}
