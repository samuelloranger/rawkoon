import { createFileRoute } from "@tanstack/react-router";
import { getCurrentUser } from "@/lib/auth";
import { requireBooksEnabled } from "@/lib/routing/useFeatures";
import { ReaderPage } from "@/features/reader/ReaderPage";
import { redirectToLogin } from "@/lib/auth/redirectToLogin";

export const Route = createFileRoute("/books/$bookId/read")({
  beforeLoad: async ({ context, location }) => {
    const user = await getCurrentUser();
    if (!user) throw redirectToLogin(location);
    await requireBooksEnabled(context.queryClient);
    return { user };
  },
  component: ReadRoute,
});

function ReadRoute() {
  const { bookId } = Route.useParams();
  return <ReaderPage bookId={Number(bookId)} />;
}
