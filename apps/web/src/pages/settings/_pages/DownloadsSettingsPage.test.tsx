import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/render";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => ({ view: "import" }),
}));
vi.mock("@/features/seeding/hooks/useSeeding", () => ({
  useSeeding: () => ({ data: undefined }),
}));
vi.mock("@/features/seeding/hooks/useOrphans", () => ({
  useOrphans: () => ({ data: { orphans: [] } }),
}));
vi.mock("@/features/downloadsImport/DownloadsImportPage", () => ({
  DownloadsImportView: () => <div>import-view</div>,
}));
vi.mock("@/features/seeding/components/SeedingView", () => ({
  SeedingView: () => null,
}));
vi.mock("@/features/seeding/components/OrphansView", () => ({
  OrphansView: () => null,
}));
vi.mock("@/pages/medias/_component/LibraryHistoryTab", () => ({
  LibraryHistoryTab: () => null,
}));

import { DownloadsSettingsPage } from "./DownloadsSettingsPage";

describe("DownloadsSettingsPage", () => {
  it("keeps only the live download tabs", () => {
    renderWithProviders(<DownloadsSettingsPage />);
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "downloadsPage.tabs.import",
      "downloadsPage.tabs.seeding",
      "downloadsPage.tabs.orphans",
      "downloadsPage.tabs.history",
    ]);
    expect(screen.getByText("import-view")).toBeInTheDocument();
  });
});
