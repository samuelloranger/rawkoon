import { createFileRoute } from "@tanstack/react-router";
import { getCurrentUser } from "@/lib/auth";
import { requireBooksEnabled } from "@/lib/routing/useFeatures";
import { BookDetailPage } from "@/pages/books/_component/BookDetailPage";
import { redirectToLogin } from "@/lib/auth/redirectToLogin";

export const Route = createFileRoute("/books/$bookId/")({
  beforeLoad: async ({ context, location }) => {
    const user = await getCurrentUser();
    if (!user) throw redirectToLogin(location);
    await requireBooksEnabled(context.queryClient);
    return { user };
  },
  component: BookDetailRoute,
});

function BookDetailRoute() {
  const { bookId } = Route.useParams();
  return <BookDetailPage bookId={Number(bookId)} />;
}
