import { createFileRoute } from "@tanstack/react-router";
import { getCurrentUser } from "@/lib/auth";
import { requireBooksEnabled } from "@/lib/routing/useFeatures";
import { BooksPage } from "@/pages/books/_component/BooksPage";
import { redirectToLogin } from "@/lib/auth/redirectToLogin";

export const Route = createFileRoute("/books/")({
  beforeLoad: async ({ context, location }) => {
    const user = await getCurrentUser();
    if (!user) throw redirectToLogin(location);
    await requireBooksEnabled(context.queryClient);
    return { user };
  },
  component: BooksPage,
});
