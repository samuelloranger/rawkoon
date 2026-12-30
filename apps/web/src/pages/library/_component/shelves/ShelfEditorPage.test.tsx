import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { HttpError } from "@/lib/api/httpClient";
import { queryKeys } from "@/lib/queryKeys";
import { renderWithProviders, screen, waitFor } from "@/test-utils/render";
import { ShelfEditorPage } from "./ShelfEditorPage";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => vi.fn(),
}));
vi.mock("@/lib/auth/useAuth", () => ({
  useAuth: () => ({ user: { is_admin: false } }),
}));
vi.mock("./ShelfCover", () => ({ ShelfCover: () => null }));
vi.mock("./ShelfEntriesList", () => ({ ShelfEntriesList: () => null }));

const shelf = {
  id: 1,
  name: "Weekend picks",
  description: null,
  cover: { style: "collage", posters: [] },
  entry_count: 0,
  entries: [],
};

describe("ShelfEditorPage load errors", () => {
  it("says a missing shelf was not found", async () => {
    const fetcher = vi.fn().mockRejectedValue(new HttpError("Not found", 404));
    renderWithProviders(<ShelfEditorPage shelfId={1} />, { fetcher });
    expect(await screen.findByText("shelves.notFound")).toBeTruthy();
  });

  it("keeps a loaded shelf on screen when a refetch fails", async () => {
    const fetcher = vi.fn().mockResolvedValue({ shelf });
    const { queryClient } = renderWithProviders(
      <ShelfEditorPage shelfId={1} />,
      { fetcher },
    );
    expect(await screen.findAllByText("Weekend picks")).not.toHaveLength(0);

    fetcher.mockRejectedValue(new HttpError("Server error", 500));
    await queryClient.refetchQueries({
      queryKey: queryKeys.shelves.detail(1),
    });
    await waitFor(() =>
      expect(
        queryClient.getQueryState(queryKeys.shelves.detail(1))?.status,
      ).toBe("error"),
    );
    expect(screen.queryAllByText("Weekend picks")).not.toHaveLength(0);
    expect(screen.queryByText("shelves.backToList")).toBeTruthy();
    expect(screen.queryByText("common.failedToLoad")).toBeNull();
  });
});
