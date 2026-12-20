import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DiscoverPanel } from "@/pages/medias/_component/DiscoverPanel";
import { HttpError } from "@/lib/api/httpClient";

const setState = vi.fn();
const refetch = vi.fn();
const refetchGenres = vi.fn();
const refetchProviders = vi.fn();
let isAdmin = true;
let isFetchingDiscover = false;
let data:
  | {
      items: { id: string; already_exists: boolean }[];
      total_pages: number;
      total_results: number;
      page: number;
      region: string;
    }
  | undefined;
let discoverError: unknown = null;
let genresError: unknown = null;
let providersError: unknown = null;
let pageState: {
  type: "movie" | "tv";
  provider: number | null;
  genre: number | null;
  sort: string;
  lang: string | null;
  hide_owned: boolean;
  page: number;
} = {
  type: "movie",
  provider: null,
  genre: null,
  sort: "popularity.desc",
  lang: null,
  hide_owned: false,
  page: 1,
};

const tmdbNotConfigured = () =>
  new HttpError("TMDB is not configured", 400, undefined, {
    error: "TMDB is not configured",
    code: "tmdb_not_configured",
  });

vi.mock("@tanstack/react-router", () => ({
  useSearch: () => ({}),
  Link: ({ to, children }: { to: string; children: ReactNode }) => (
    <a href={to}>{children}</a>
  ),
}));
vi.mock("@/lib/auth/useAuth", () => ({
  useCurrentUser: () => ({ data: { is_admin: isAdmin } }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (k: string, o?: { count?: number }) =>
      o?.count != null ? `${k}:${o.count}` : k,
    i18n: { language: "en" },
  }),
}));
vi.mock("@/pages/medias/_component/useDiscoverPageState", () => ({
  useDiscoverPageState: () => ({
    state: pageState,
    setState,
  }),
}));
vi.mock("@/features/medias/hooks/useDiscoverMedias", () => ({
  useDiscoverMedias: () => ({
    data,
    error: discoverError,
    isError: discoverError != null,
    isFetching: isFetchingDiscover,
    isPlaceholderData: false,
    refetch,
  }),
}));
vi.mock("@/features/medias/hooks/useMediaGenres", () => ({
  useMediaGenres: () => ({
    data: { genres: [] },
    error: genresError,
    refetch: refetchGenres,
  }),
}));
vi.mock("@/features/medias/hooks/useStreamingProviders", () => ({
  useStreamingProviders: () => ({
    data: { providers: [] },
    error: providersError,
    refetch: refetchProviders,
  }),
}));
vi.mock("@/pages/medias/_component/useDiscoverScrollToAnchor", () => ({
  useDiscoverScrollToAnchor: () => {},
}));
vi.mock("@/pages/medias/_component/discover/DiscoverToolbar", () => ({
  DiscoverToolbar: () => <div />,
}));
vi.mock("@/pages/medias/_component/discover/DiscoverPagination", () => ({
  DiscoverPagination: () => <div />,
}));
vi.mock("@/pages/medias/_component/discover/DiscoverResultsGrid", () => ({
  DiscoverResultsGrid: ({
    items: shown,
    noResultsLabel,
  }: {
    items: { id: string }[] | undefined;
    noResultsLabel: string;
  }) => (
    <div>
      {shown?.length
        ? shown.map((i) => <span key={i.id}>{i.id}</span>)
        : noResultsLabel}
    </div>
  ),
}));

describe("DiscoverPanel error states", () => {
  beforeEach(() => {
    setState.mockReset();
    refetch.mockReset();
    refetchGenres.mockReset();
    refetchProviders.mockReset();
    isAdmin = true;
    isFetchingDiscover = false;
    data = undefined;
    discoverError = null;
    genresError = null;
    providersError = null;
    pageState = {
      type: "movie",
      provider: null,
      genre: null,
      sort: "popularity.desc",
      lang: null,
      hide_owned: false,
      page: 1,
    };
  });

  it("explains TMDB not configured and links an admin to Settings → Connections", () => {
    discoverError = tmdbNotConfigured();
    render(<DiscoverPanel />);

    expect(
      screen.getByText("medias.discover.tmdbNotConfiguredTitle"),
    ).toBeTruthy();
    expect(
      screen.getByText("medias.discover.tmdbNotConfiguredAdminDescription"),
    ).toBeTruthy();
    const link = screen.getByRole("link", {
      name: "medias.discover.openConnectionsSettings",
    });
    expect(link.getAttribute("href")).toBe("/settings/connections");
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByText("medias.discover.noResults")).toBeNull();
    expect(screen.queryByRole("button", { name: "common.retry" })).toBeNull();
  });

  it("shows the member explanation without a settings link", () => {
    isAdmin = false;
    discoverError = tmdbNotConfigured();
    render(<DiscoverPanel />);

    expect(
      screen.getByText("medias.discover.tmdbNotConfiguredMemberDescription"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("link", {
        name: "medias.discover.openConnectionsSettings",
      }),
    ).toBeNull();
  });

  it("treats a genres tmdb_not_configured failure as not configured", () => {
    genresError = tmdbNotConfigured();
    render(<DiscoverPanel />);

    expect(
      screen.getByText("medias.discover.tmdbNotConfiguredTitle"),
    ).toBeTruthy();
  });

  it("surfaces a generic discover failure with a retry action", () => {
    discoverError = new HttpError(
      "TMDB discover request failed",
      502,
      undefined,
      {
        error: "TMDB discover request failed",
      },
    );
    render(<DiscoverPanel />);

    expect(screen.getByText("medias.discover.loadFailedTitle")).toBeTruthy();
    expect(screen.getByText("TMDB discover request failed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(refetchGenres).not.toHaveBeenCalled();
    expect(refetchProviders).not.toHaveBeenCalled();
  });

  it("refetches failed genres and providers queries on retry", () => {
    discoverError = new HttpError(
      "TMDB discover request failed",
      502,
      undefined,
      {
        error: "TMDB discover request failed",
      },
    );
    genresError = new HttpError("Failed to fetch genres", 500);
    providersError = new HttpError("Failed to fetch providers", 500);
    render(<DiscoverPanel />);

    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(refetchGenres).toHaveBeenCalledTimes(1);
    expect(refetchProviders).toHaveBeenCalledTimes(1);
  });

  it("keeps the error alert visible while fetching with an error", () => {
    discoverError = new HttpError(
      "TMDB discover request failed",
      502,
      undefined,
      {
        error: "TMDB discover request failed",
      },
    );
    isFetchingDiscover = true;
    render(<DiscoverPanel />);

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("medias.discover.loadFailedTitle")).toBeTruthy();
    const button = screen.getByRole("button", { name: "common.retry" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(refetch).not.toHaveBeenCalled();
  });

  it("keeps the alert and retry focus while the refetch clears the error (TanStack pending transition)", () => {
    discoverError = new HttpError(
      "TMDB discover request failed",
      502,
      undefined,
      {
        error: "TMDB discover request failed",
      },
    );
    // Simulate TanStack Query refetching a dataless query: it clears the
    // error, flips to pending/fetching, and the promise stays unsettled here.
    refetch.mockImplementationOnce(() => {
      discoverError = null;
      isFetchingDiscover = true;
      return new Promise(() => {});
    });
    const { rerender } = render(<DiscoverPanel />);

    const button = screen.getByRole("button", { name: "common.retry" });
    button.focus();
    fireEvent.click(button);
    // The observer notification for the pending state.
    rerender(<DiscoverPanel />);

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("medias.discover.loadFailedTitle")).toBeTruthy();
    expect(screen.queryByText("TMDB discover request failed")).toBeNull();
    const retry = screen.getByRole("button", { name: "common.retry" });
    expect(retry).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button);
  });

  it("drops the stale retry alert when filters change during a retry", () => {
    discoverError = new HttpError(
      "TMDB discover request failed",
      502,
      undefined,
      {
        error: "TMDB discover request failed",
      },
    );
    refetch.mockImplementationOnce(() => {
      discoverError = null;
      isFetchingDiscover = true;
      return new Promise(() => {});
    });
    const { rerender } = render(<DiscoverPanel />);

    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    rerender(<DiscoverPanel />);
    expect(screen.getByRole("alert")).toBeTruthy();

    // Same pending retry, new filters: the stale alert must give way to the
    // new query state (the mocked grid stands in for its loading/result area).
    pageState = { ...pageState, genre: 28 };
    rerender(<DiscoverPanel />);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "common.retry" })).toBeNull();
    expect(screen.getByText("medias.discover.noResults")).toBeTruthy();
  });

  it("still renders results when discover succeeds", () => {
    data = {
      items: [{ id: "a", already_exists: false }],
      total_pages: 1,
      total_results: 1,
      page: 1,
      region: "CA",
    };
    render(<DiscoverPanel />);

    expect(screen.getByText("a")).toBeTruthy();
    expect(
      screen.queryByText("medias.discover.tmdbNotConfiguredTitle"),
    ).toBeNull();
    expect(screen.queryByText("medias.discover.loadFailedTitle")).toBeNull();
  });
});
