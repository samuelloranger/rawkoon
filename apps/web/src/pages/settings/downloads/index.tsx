import { createFileRoute, redirect } from "@tanstack/react-router";
import { settingsGuard } from "@/pages/settings/_lib/settingsGuard";
import { DownloadsSettingsPage } from "@/pages/settings/_pages/DownloadsSettingsPage";
import type { DownloadsView } from "@/pages/settings/_pages/DownloadsSettingsPage";

type LegacyImportsView = "arr" | "seerr";
type DownloadsSearchView = DownloadsView | LegacyImportsView;

const VIEWS: DownloadsSearchView[] = [
  "import",
  "seeding",
  "orphans",
  "history",
  "arr",
  "seerr",
];

export const Route = createFileRoute("/settings/downloads/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { view?: DownloadsSearchView } => ({
    view: VIEWS.includes(search.view as DownloadsSearchView)
      ? (search.view as DownloadsSearchView)
      : undefined,
  }),
  beforeLoad: async ({ location, search }) => {
    // The Radarr/Sonarr and Seerr tabs moved to Settings → Imports; keep old bookmarks working.
    if (search.view === "arr" || search.view === "seerr") {
      throw redirect({
        to: "/settings/imports",
        search: { view: search.view === "seerr" ? "seerr" : undefined },
        replace: true,
      });
    }
    return settingsGuard({ adminOnly: true })({ location });
  },
  component: DownloadsSettingsPage,
});
