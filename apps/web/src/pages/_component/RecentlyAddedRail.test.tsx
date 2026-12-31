import { describe, it, expect, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import { renderWithProviders } from "@/test-utils/render";
import { recordLanded } from "@/features/medias/hooks/useLandedArrivals";
import { RecentlyAddedRail } from "@/pages/_component/RecentlyAddedRail";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));

const RECENTLY_ADDED_QS = "page=1&limit=24&sort_by=added_at&sort_dir=desc";

describe("RecentlyAddedRail", () => {
  it("requests a paged added_at desc slice and renders items in API order", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      items: [
        {
          id: 2,
          title: "New",
          poster_url: "/n.jpg",
          added_at: "2026-06-01T00:00:00Z",
        },
        {
          id: 1,
          title: "Old",
          poster_url: "/o.jpg",
          added_at: "2026-01-01T00:00:00Z",
        },
      ],
    });
    renderWithProviders(<RecentlyAddedRail />, { fetcher });
    await waitFor(() => expect(screen.getByText("New")).toBeInTheDocument());
    expect(screen.getByText("Old")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining(`/api/library?${RECENTLY_ADDED_QS}`),
    );
  });

  it("renders library items as client-side navigations, not new-tab links", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      items: [
        {
          id: 1,
          title: "Dune",
          poster_url: "/d.jpg",
          added_at: "2026-01-01T00:00:00Z",
        },
      ],
    });
    renderWithProviders(<RecentlyAddedRail />, { fetcher });
    const card = await screen.findByRole("button", { name: "Dune" });
    expect(card).not.toHaveAttribute("target");
  });

  it("shows the empty state for an empty library", async () => {
    const fetcher = vi.fn().mockResolvedValue({ items: [] });
    renderWithProviders(<RecentlyAddedRail />, { fetcher });
    // The global test setup mocks i18n so `t(key)` returns the key itself;
    // the empty label resolves to its translation key.
    await waitFor(() =>
      expect(
        screen.getByText("dashboard.home.recentlyAddedEmpty"),
      ).toBeInTheDocument(),
    );
  });
});

describe("RecentlyAddedRail load failure", () => {
  it("shows an error with retry instead of claiming the library is empty", async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error("boom"));
    renderWithProviders(<RecentlyAddedRail />, { fetcher });
    await waitFor(() =>
      expect(screen.getByText("dashboard.home.loadError")).toBeInTheDocument(),
    );
    expect(
      screen.queryByText("dashboard.home.recentlyAddedEmpty"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "common.retry" }),
    ).toBeInTheDocument();
  });
});

describe("RecentlyAddedRail just landed", () => {
  it("pins a fresh arrival first, stamped, with the fetched title, once", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      items: [
        { id: 1, title: "Old", poster_url: "/o.jpg", added_at: "2026-01-01" },
        { id: 2, title: "Show", poster_url: "/s.jpg", added_at: "2026-01-02" },
      ],
    });
    const { queryClient } = renderWithProviders(<RecentlyAddedRail />, {
      fetcher,
    });
    await waitFor(() => expect(screen.getByText("Old")).toBeInTheDocument());
    act(() =>
      recordLanded(queryClient, {
        mediaId: 2,
        mediaType: "tv",
        title: "Show (event title)",
        posterUrl: null,
        season: 1,
        episode: 4,
        episodeCount: null,
        ts: Date.now(),
      }),
    );
    expect(
      await screen.findByText("dashboard.landed.stamp"),
    ).toBeInTheDocument();
    expect(screen.getByText("S01E04")).toBeInTheDocument();
    expect(screen.queryByText("Show (event title)")).not.toBeInTheDocument();
    const labels = screen
      .getAllByText(/^(Show|Old)$/)
      .map((e) => e.textContent);
    expect(labels).toEqual(["Show", "Old"]);
  });
});
