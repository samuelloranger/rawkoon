import { createFileRoute } from "@tanstack/react-router";
import { getCurrentUser } from "@/lib/auth";
import { ShelvesPage } from "@/pages/library/_component/shelves/ShelvesPage";
import { redirectToLogin } from "@/lib/auth/redirectToLogin";

export const Route = createFileRoute("/library/shelves/")({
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
  component: ShelvesPage,
});
