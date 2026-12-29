import { createFileRoute } from "@tanstack/react-router";
import { getCurrentUser } from "@/lib/auth";
import { prefetchRouteDataOptimistic } from "@/lib/routing/prefetch";
import { HomePage } from "@/pages/_component/HomePage";
import { redirectToLogin } from "@/lib/auth/redirectToLogin";

export const Route = createFileRoute("/")({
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
  loader: ({ context }) => {
    prefetchRouteDataOptimistic(context.queryClient, "/");
  },
  component: HomePage,
});
