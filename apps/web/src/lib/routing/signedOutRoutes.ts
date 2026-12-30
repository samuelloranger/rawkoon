const SIGNED_OUT_ROUTES: readonly string[] = [
  "/login",
  "/accept-invitation",
  "/reset-password",
  "/forgot-password",
];

/** A page for visitors without a session: no navigation, quick actions or player. */
export function isSignedOutPath(path: string): boolean {
  // The router also matches other cases and trailing slashes, and keeps them in the pathname.
  return SIGNED_OUT_ROUTES.includes(path.replace(/\/+$/, "").toLowerCase());
}
