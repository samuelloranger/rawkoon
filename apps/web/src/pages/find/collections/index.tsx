import { createFileRoute } from "@tanstack/react-router";
import { getCurrentUser } from "@/lib/auth";
import { prefetchRouteData } from "@/lib/routing/prefetch";
import { CollectionsPage } from "@/pages/medias/_component/CollectionsPage";
import { redirectToLogin } from "@/lib/auth/redirectToLogin";

export const Route = createFileRoute("/find/collections/")({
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
    await prefetchRouteData(context.queryClient, "/find/collections");
  },
  component: CollectionsPage,
});
