import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/render";

const navigate = vi.fn();
const state = vi.hoisted(() => ({ view: undefined as string | undefined }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useSearch: () => ({ view: state.view }),
}));
vi.mock("@/pages/settings/_component/ArrLibraryImportPanel", () => ({
  ArrLibraryImportPanel: () => <div>arr-panel</div>,
}));
vi.mock("@/pages/settings/_component/SeerrImportPanel", () => ({
  SeerrImportPanel: () => <div>seerr-panel</div>,
}));
vi.mock(
  "@/pages/settings/_component/integrations/SeerrIntegrationSection",
  () => ({
    SeerrIntegrationSection: () => <div>seerr-integration</div>,
  }),
);

import { ImportsSettingsPage } from "./ImportsSettingsPage";

describe("ImportsSettingsPage", () => {
  beforeEach(() => {
    state.view = undefined;
    navigate.mockReset();
  });

  it("shows the Radarr/Sonarr import by default", () => {
    renderWithProviders(<ImportsSettingsPage />);
    expect(screen.getByText("arr-panel")).toBeInTheDocument();
    expect(screen.queryByText("seerr-panel")).toBeNull();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "importsPage.tabs.arr",
      "importsPage.tabs.seerr",
    ]);
  });

  it("shows the Seerr connection and import on the Seerr tab", () => {
    state.view = "seerr";
    renderWithProviders(<ImportsSettingsPage />);
    expect(screen.getByText("seerr-integration")).toBeInTheDocument();
    expect(screen.getByText("seerr-panel")).toBeInTheDocument();
    expect(screen.queryByText("arr-panel")).toBeNull();
  });

  it("switches tabs through the view search param", () => {
    const { unmount } = renderWithProviders(<ImportsSettingsPage />);
    fireEvent.click(
      screen.getByRole("tab", { name: "importsPage.tabs.seerr" }),
    );
    expect(navigate).toHaveBeenCalledWith({
      to: "/settings/imports",
      search: { view: "seerr" },
      replace: true,
    });
    unmount();
    navigate.mockReset();
    state.view = "seerr";
    renderWithProviders(<ImportsSettingsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "importsPage.tabs.arr" }));
    expect(navigate).toHaveBeenCalledWith({
      to: "/settings/imports",
      search: { view: undefined },
      replace: true,
    });
  });
});
