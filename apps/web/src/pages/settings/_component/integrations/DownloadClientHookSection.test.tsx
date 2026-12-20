import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import type { DownloadClientHookConfig } from "@rawkoon/shared/types";
import { renderWithProviders } from "@/test-utils/render";
import { DownloadClientHookSection } from "./DownloadClientHookSection";
import { HOOK_I18N } from "./downloadClientHookI18n";

const config: DownloadClientHookConfig = {
  status: "active",
  callbackUrl: "https://example.com/hook",
  autoConfigure: true,
  lastSeenAt: null,
  activeHookedSecs: 120,
  token: "test-token",
  qbittorrentCommand: "",
  delugeScript: "",
  transmissionScript: "",
};

describe("DownloadClientHookSection auto-configure switch", () => {
  it("names the switch after its visible label and toggles it", async () => {
    const fetcher = vi.fn(async () => config);
    renderWithProviders(<DownloadClientHookSection />, { fetcher });

    const sw = await screen.findByRole("switch", {
      name: `${HOOK_I18N}.autoConfigure`,
    });
    expect(sw).toHaveAttribute("aria-checked", "true");
    fireEvent.click(sw);
    expect(sw).toHaveAttribute("aria-checked", "false");
  });
});
