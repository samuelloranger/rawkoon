import type { FakeQuery } from "./kysely";

type ClaimableRow = { status: string; decidedAt?: Date | string | null };

/**
 * Splits the `unclaimed` condition off a `media_requests` write: it is an OR,
 * which the fake's flat `where` cannot express.
 */
export function splitClaimCondition({ sql, where }: FakeQuery) {
  if (!sql.includes('"decided_at" is null or')) {
    return { where, allows: (_row: ClaimableRow) => true };
  }
  const {
    "status !=": _status,
    "decided_at is": _null,
    "decided_at <": cutoff,
    ...rest
  } = where;
  return {
    where: rest,
    allows: ({ status, decidedAt }: ClaimableRow) =>
      status !== "pending" ||
      !decidedAt ||
      new Date(decidedAt) < (cutoff as Date),
  };
}
