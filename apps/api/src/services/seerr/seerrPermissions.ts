import type { SeerrUser } from "@rawkoon/api/services/seerr/seerrClient";

// Overseerr / Seerr permission bits (server/lib/permissions.ts).
const PERM_ADMIN = 2;
const PERM_MANAGE_SETTINGS = 4;
const PERM_MANAGE_USERS = 8;
const PERM_MANAGE_REQUESTS = 16;
const PERM_REQUEST = 32;
const PERM_AUTO_APPROVE = 128;
const PERM_AUTO_APPROVE_MOVIE = 256;
const PERM_AUTO_APPROVE_TV = 512;
const PERM_REQUEST_4K = 1024;
const PERM_AUTO_APPROVE_4K = 32768;
const PERM_AUTO_APPROVE_4K_MOVIE = 65536;
const PERM_AUTO_APPROVE_4K_TV = 131072;
const PERM_REQUEST_MOVIE = 262144;
const PERM_REQUEST_TV = 524288;
const PERM_MANAGE_ISSUES = 1048576;
const PERM_AUTO_REQUEST = 8388608;
const PERM_AUTO_REQUEST_MOVIE = 16777216;
const PERM_AUTO_REQUEST_TV = 33554432;

export function isSeerrAdmin(permissions: number): boolean {
  return (permissions & PERM_ADMIN) !== 0;
}

export function permissionDifferences(
  seerr: SeerrUser,
  existingAdmin: boolean | null | undefined,
): string[] {
  const p = seerr.permissions;
  const isAdmin = isSeerrAdmin(p);
  const differences: string[] = [];
  if (existingAdmin != null && Boolean(existingAdmin) !== isAdmin) {
    differences.push(
      isAdmin
        ? "Seerr admin; this existing Rawkoon account keeps its current role."
        : "Rawkoon admin; the Seerr account is not an admin.",
    );
  }
  if (isAdmin) return differences;
  const canRequest =
    (p & PERM_REQUEST) !== 0 ||
    (p & PERM_REQUEST_MOVIE) !== 0 ||
    (p & PERM_REQUEST_TV) !== 0;
  if (!canRequest) {
    differences.push(
      "Cannot request titles in Seerr; Rawkoon has no read-only role, so this user will be able to request.",
    );
  }
  const autoApprove =
    p &
    (PERM_AUTO_APPROVE |
      PERM_AUTO_APPROVE_MOVIE |
      PERM_AUTO_APPROVE_TV |
      PERM_AUTO_APPROVE_4K |
      PERM_AUTO_APPROVE_4K_MOVIE |
      PERM_AUTO_APPROVE_4K_TV |
      PERM_AUTO_REQUEST |
      PERM_AUTO_REQUEST_MOVIE |
      PERM_AUTO_REQUEST_TV);
  if (autoApprove) {
    differences.push(
      "Auto-approval permissions have no Rawkoon equivalent; requests will need approval.",
    );
  }
  if (
    p &
    (PERM_MANAGE_SETTINGS |
      PERM_MANAGE_USERS |
      PERM_MANAGE_REQUESTS |
      PERM_MANAGE_ISSUES)
  ) {
    differences.push(
      "Seerr management permissions have no Rawkoon equivalent.",
    );
  }
  if (p & PERM_REQUEST_4K) {
    differences.push("4K request permissions have no Rawkoon equivalent.");
  }
  return differences;
}
