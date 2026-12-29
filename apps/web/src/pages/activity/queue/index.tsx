import { createFileRoute, redirect } from "@tanstack/react-router";
import { getCurrentUser } from "@/lib/auth";
import { QueuePage } from "@/pages/activity/queue/QueuePage";
import { redirectToLogin } from "@/lib/auth/redirectToLogin";

export const Route = createFileRoute("/activity/queue/")({
  beforeLoad: async ({ location }) => {
    try {
      const user = await getCurrentUser();
      if (!user) throw redirectToLogin(location);
      if (!user.is_admin) throw redirect({ to: "/activity", replace: true });
      return { user };
    } catch (e: unknown) {
      if ((e as { status?: number })?.status === 429) return { user: null };
      throw e;
    }
  },
  component: QueuePage,
});
