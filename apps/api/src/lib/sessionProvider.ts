import { JELLYFIN_PROVIDER_ID } from "@rawkoon/api/services/jellyfin/jellyfinUsers";

/** Which sign-in method opened a session, from the better-auth endpoint path. */
export function sessionProviderId(
  path: string,
  params?: { id?: string },
): string | null {
  if (path === "/sign-in/email") return "credential";
  if (path === "/sign-in/jellyfin") return JELLYFIN_PROVIDER_ID;
  if (path.startsWith("/callback/")) {
    // The path is the route pattern "/callback/:id"; the provider is in its params.
    return params?.id ?? null;
  }
  return null;
}
