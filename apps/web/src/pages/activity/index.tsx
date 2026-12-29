import { createFileRoute } from "@tanstack/react-router";
import { getCurrentUser } from "@/lib/auth";
import { prefetchRouteData } from "@/lib/routing/prefetch";
import { NotificationsPage } from "@/pages/activity/_component/NotificationsPage";
import { redirectToLogin } from "@/lib/auth/redirectToLogin";

export const Route = createFileRoute("/activity/")({
  beforeLoad: async ({ location }) => {
    try {
      const user = await getCurrentUser();
      if (!user) throw redirectToLogin(location);
      return { user };
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 429) return { user: null };
      throw e;
    }
  },
  loader: async ({ context }) => {
    await prefetchRouteData(context.queryClient, "/activity");
  },
  component: NotificationsPage,
});
