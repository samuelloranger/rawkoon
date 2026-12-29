import { createFileRoute } from "@tanstack/react-router";
import { getCurrentUser } from "@/lib/auth";
import { prefetchRouteData } from "@/lib/routing/prefetch";
import { Calendar } from "@/pages/activity/calendar/_component/Calendar";
import type { CalendarSearchParams } from "@/pages/activity/calendar/_component/Calendar";
import { redirectToLogin } from "@/lib/auth/redirectToLogin";

export const Route = createFileRoute("/activity/calendar/")({
  validateSearch: (search: Record<string, unknown>): CalendarSearchParams => ({
    date:
      typeof search.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(search.date)
        ? search.date
        : undefined,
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
  loader: async ({ context }) => {
    await prefetchRouteData(context.queryClient, "/activity/calendar");
  },
  component: Calendar,
});
