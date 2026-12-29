import { createFileRoute } from "@tanstack/react-router";
import { getCurrentUser } from "@/lib/auth";
import { RequestsPage } from "@/pages/activity/requests/_component/RequestsPage";
import { redirectToLogin } from "@/lib/auth/redirectToLogin";

export const Route = createFileRoute("/activity/requests/")({
  beforeLoad: async ({ location }) => {
    const user = await getCurrentUser();
    if (!user) throw redirectToLogin(location);
    return { user };
  },
  component: RequestsPage,
});
