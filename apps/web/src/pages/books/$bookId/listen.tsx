import { createFileRoute } from "@tanstack/react-router";
import { getCurrentUser } from "@/lib/auth";
import { requireBooksEnabled } from "@/lib/routing/useFeatures";
import { ListenPage } from "@/features/player/ListenPage";
import { redirectToLogin } from "@/lib/auth/redirectToLogin";

export const Route = createFileRoute("/books/$bookId/listen")({
  beforeLoad: async ({ context, location }) => {
    const user = await getCurrentUser();
    if (!user) throw redirectToLogin(location);
    await requireBooksEnabled(context.queryClient);
    return { user };
  },
  component: ListenRoute,
});

function ListenRoute() {
  const { bookId } = Route.useParams();
  return <ListenPage bookId={Number(bookId)} />;
}
