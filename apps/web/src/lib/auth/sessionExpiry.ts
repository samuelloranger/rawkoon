import { webFetcher } from "@/lib/api/fetcher";
import { clearUser, isSignedIn } from "@/lib/auth";
import { fetchAuthMeUser } from "@/lib/auth/fetchAuthMeUser";

let checking = false;

/**
 * Sends a signed-in app back to sign-in once its session is gone. Some 401s are
 * not about the session, so `/me` decides.
 */
export async function handleSessionExpiry(): Promise<void> {
  if (checking || !isSignedIn()) return;
  checking = true;
  try {
    if (await fetchAuthMeUser(webFetcher)) return;
    // Signed out on purpose while we were asking: that flow navigates itself.
    if (!isSignedIn()) return;
    clearUser();
    const here = window.location.pathname + window.location.search;
    // A full load, so no screen or stream of the old session survives.
    window.location.assign(
      here === "/" ? "/login" : `/login?redirect=${encodeURIComponent(here)}`,
    );
  } catch {
    // Offline or a server error says nothing about the session.
  } finally {
    checking = false;
  }
}
