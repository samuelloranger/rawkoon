import { db } from "@rawkoon/api/db/client";
import { isUniqueViolation } from "@rawkoon/api/db/errors";
import type { Models, Scalars } from "@rawkoon/api/db/types";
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
      invitation: Scalars<Models.public_Invitation>;
    };

export async function createInvitation(
  input: CreateInvitationInput,
): Promise<CreateInvitationResult> {
  const existingUser = await db.orm.public.User.where({
    email: input.email,
  }).first();
  if (existingUser) return { kind: "user_exists" };

  const existingInvitation = await db.orm.public.Invitation.where({
    email: input.email,
    status: "pending",
  })
    .where((r) => r.expiresAt.gt(new Date()))
    .first();
  if (existingInvitation) return { kind: "pending_exists" };

  const token = generateOpaqueToken();
  const locale = (input.locale || "en").trim().slice(0, 10);
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);

  try {
    const invitation = await db.orm.public.Invitation.create({
      email: input.email,
      token: hashOpaqueToken(token),
      status: "pending",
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

export const listInvitations = () =>
  db.orm.public.Invitation.include("inviter", (i) =>
    i.select("name", "email", "firstName", "lastName"),
  )
    .orderBy((r) => r.createdAt.desc())
    .all();

export type PendingInvitationChange =
  | { kind: "not_found" }
  | { kind: "not_pending" }
  // The row stopped being pending between the read and the guarded update.
  | { kind: "raced" };

export async function regenerateInvitation(
  id: number,
): Promise<PendingInvitationChange | { kind: "ok"; token: string }> {
  const invitation = await db.orm.public.Invitation.where({ id }).first();
  if (!invitation) return { kind: "not_found" };
  if (invitation.status !== "pending") return { kind: "not_pending" };

  const token = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);

  const count = await db.orm.public.Invitation.where({
    id,
    status: "pending",
  }).updateAndCount({ token: hashOpaqueToken(token), expiresAt });
  if (count === 0) return { kind: "raced" };
  return { kind: "ok", token };
}

export async function revokeInvitation(
  id: number,
): Promise<PendingInvitationChange | { kind: "ok" }> {
  const invitation = await db.orm.public.Invitation.where({ id }).first();
  if (!invitation) return { kind: "not_found" };
  if (invitation.status !== "pending") return { kind: "not_pending" };

  const count = await db.orm.public.Invitation.where({
    id,
    status: "pending",
  }).updateAndCount({ status: "revoked" });
  if (count === 0) return { kind: "raced" };
  return { kind: "ok" };
}
