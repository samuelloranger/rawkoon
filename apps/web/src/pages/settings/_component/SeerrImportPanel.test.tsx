import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  SeerrImportPreview,
  SeerrImportResult,
} from "@rawkoon/shared/types";
import { renderWithProviders } from "@/test-utils/render";
import { ADMIN_ENDPOINTS } from "@/lib/endpoints";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { SeerrImportPanel } from "./SeerrImportPanel";

const preview: SeerrImportPreview = {
  version: "2.0.0",
  users: {
    total: 2,
    create: 1,
    link: 1,
    linked: 0,
    conflict: 0,
    admins: 1,
    permission_differences: 1,
    items: [
      {
        seerr_user_id: 1,
        email: "admin@example.com",
        display_name: "Admin",
        action: "create",
        rawkoon_user_id: null,
        seerr_permissions: 34,
        mapped_is_admin: true,
        permission_differences: [],
      },
      {
        seerr_user_id: 2,
        email: "viewer@example.com",
        display_name: "Viewer",
        action: "link",
        rawkoon_user_id: "rk-viewer",
        seerr_permissions: 0,
        mapped_is_admin: false,
        permission_differences: ["Cannot request titles in Seerr; ..."],
      },
    ],
  },
  requests: {
    total: 2,
    pending: 1,
    approved: 1,
    available: 0,
    skipped_declined: 1,
    skipped_4k: 0,
    skipped_blocklisted: 0,
    warnings: [],
    merged_duplicates: 0,
    matched_in_library: 0,
    unmatched: 2,
    items: [
      {
        seerr_request_ids: [10],
        tmdb_id: 100,
        type: "movie",
        title: "Pending Movie",
        year: 2020,
        poster_url: null,
        status: "pending",
        requester: {
          seerr_user_id: 2,
          email: "viewer@example.com",
          display_name: "Viewer",
          rawkoon_user_id: "rk-viewer",
        },
        seasons: [],
        in_library: false,
        action: "create",
      },
      {
        seerr_request_ids: [11],
        tmdb_id: 200,
        type: "show",
        title: "Approved Show",
        year: 2021,
        poster_url: null,
        status: "approved",
        requester: {
          seerr_user_id: 1,
          email: "admin@example.com",
          display_name: "Admin",
          rawkoon_user_id: null,
        },
        seasons: [1, 2],
        in_library: false,
        action: "monitor",
      },
    ],
    unmatched_titles: [
      { tmdb_id: 100, type: "movie", title: "Pending Movie" },
      { tmdb_id: 200, type: "show", title: "Approved Show" },
    ],
  },
  watchlists: {
    supported: true,
    total: 1,
    warnings: [
      "Seerr exposes only one watchlist per user (local or Plex); if a user has both, the hidden Plex entries are not imported.",
    ],
    by_user: [
      {
        seerr_user_id: 2,
        email: "viewer@example.com",
        display_name: "Viewer",
        count: 1,
      },
    ],
  },
};

const result: SeerrImportResult = {
  users: { created: 1, linked: 1, skipped: 0, errors: [] },
  requests: {
    created: 2,
    updated: 0,
    monitored_added: 1,
    skipped: 0,
    skipped_4k: 0,
    skipped_blocklisted: 0,
    warnings: [],
    errors: [],
  },
  watchlists: {
    supported: true,
    imported: 1,
    updated: 0,
    skipped: 0,
    warnings: [],
    errors: [],
  },
};

function fetcherForPreview() {
  return vi.fn(async (url: string, init?: { method?: string }) => {
    expect(init?.method).toBe("POST");
    if (url === ADMIN_ENDPOINTS.SEERR_IMPORT) return { result };
    return { preview };
  });
}

describe("SeerrImportPanel", () => {
  it("shows a dry-run preview before applying anything", async () => {
    const fetcher = fetcherForPreview();
    renderWithProviders(<SeerrImportPanel />, { fetcher });

    fireEvent.click(
      screen.getByRole("button", { name: "settings.seerrImport.preview" }),
    );
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        ADMIN_ENDPOINTS.SEERR_PREVIEW,
        expect.objectContaining({ method: "POST" }),
      ),
    );
    expect(
      await screen.findByText("settings.seerrImport.requests.unmatchedTitle"),
    ).toBeInTheDocument();
    expect(screen.getByText("Pending Movie")).toBeInTheDocument();
    expect(
      screen.getByText(/Seerr exposes only one watchlist per user/),
    ).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("asks for confirmation and shows the import result", async () => {
    const fetcher = fetcherForPreview();
    renderWithProviders(<SeerrImportPanel />, { fetcher });
    fireEvent.click(
      screen.getByRole("button", { name: "settings.seerrImport.preview" }),
    );
    const applyButtons = await screen.findAllByRole("button", {
      name: "settings.seerrImport.apply",
    });
    fireEvent.click(applyButtons[0]!);
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(dialog).getByRole("button", {
        name: "settings.seerrImport.apply",
      }),
    );
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        ADMIN_ENDPOINTS.SEERR_IMPORT,
        expect.objectContaining({ method: "POST" }),
      ),
    );
    expect(
      await screen.findByText("settings.seerrImport.applySuccess"),
    ).toBeInTheDocument();
  });
});
