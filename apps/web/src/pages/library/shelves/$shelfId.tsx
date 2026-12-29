import { createFileRoute } from "@tanstack/react-router";
import { getCurrentUser } from "@/lib/auth";
import { ShelfEditorPage } from "@/pages/library/_component/shelves/ShelfEditorPage";
import { redirectToLogin } from "@/lib/auth/redirectToLogin";

export const Route = createFileRoute("/library/shelves/$shelfId")({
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
  component: ShelfEditorRoute,
});

function ShelfEditorRoute() {
  const { shelfId } = Route.useParams();
  return <ShelfEditorPage shelfId={Number(shelfId)} />;
}
