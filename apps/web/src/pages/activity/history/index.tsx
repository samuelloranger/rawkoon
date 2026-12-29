import { createFileRoute } from "@tanstack/react-router";
import { getCurrentUser } from "@/lib/auth";
import { prefetchRouteData } from "@/lib/routing/prefetch";
import { RecentActivityPage } from "@/pages/activity/history/_component/RecentActivityPage";
import { redirectToLogin } from "@/lib/auth/redirectToLogin";

export const Route = createFileRoute("/activity/history/")({
  validateSearch: (search: Record<string, unknown>) => ({
    service: typeof search.service === "string" ? search.service : "",
    type: typeof search.type === "string" ? search.type : "",
  }),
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
  loaderDeps: ({ search: { service, type } }) => ({ service, type }),
  loader: async ({ context, deps }) => {
    await prefetchRouteData(context.queryClient, "/activity/history", deps);
  },
  component: RecentActivityPage,
});
