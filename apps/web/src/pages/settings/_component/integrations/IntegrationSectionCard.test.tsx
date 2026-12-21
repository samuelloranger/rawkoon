import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { renderWithProviders } from "@/test-utils/render";
import { IntegrationSectionCard } from "./IntegrationSectionCard";

function renderCard(overrides: { title?: string; enabled?: boolean } = {}) {
  const onEnabledChange = vi.fn();
  renderWithProviders(
    <IntegrationSectionCard
      title={overrides.title ?? "TMDB"}
      description="Configure TMDB"
      enabled={overrides.enabled ?? false}
      loading={false}
      saving={false}
      onEnabledChange={onEnabledChange}
      onSave={vi.fn()}
      onCancel={vi.fn()}
    >
      <p>card body</p>
    </IntegrationSectionCard>,
  );
  return { onEnabledChange };
}

describe("IntegrationSectionCard accessible names", () => {
  it("names the enable switch after the integration and toggles it", () => {
    const { onEnabledChange } = renderCard();
    const sw = screen.getByRole("switch", {
      name: "settings.integrations.enable name:TMDB",
    });
    expect(sw).toHaveAttribute("aria-checked", "false");
    fireEvent.click(sw);
    expect(onEnabledChange).toHaveBeenCalledWith(true);
  });

  it("names the chevron, exposes expansion state and controls the panel", () => {
    renderCard();
    const chevron = screen.getByRole("button", {
      name: "settings.integrations.expand name:TMDB",
    });
    expect(chevron).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("card body")).not.toBeInTheDocument();

    fireEvent.click(chevron);

    const collapse = screen.getByRole("button", {
      name: "settings.integrations.collapse name:TMDB",
    });
    expect(collapse).toHaveAttribute("aria-expanded", "true");
    const panelId = collapse.getAttribute("aria-controls");
    expect(panelId).toBeTruthy();
    expect(document.getElementById(panelId ?? "")).toContainElement(
      screen.getByText("card body"),
    );
  });

  it("exposes the expansion state on the header button too", () => {
    renderCard();
    const header = screen.getByRole("button", {
      name: "TMDB Configure TMDB",
    });
    expect(header).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(header);
    expect(header).toHaveAttribute("aria-expanded", "true");
    expect(header.getAttribute("aria-controls")).toBeTruthy();
  });

  it("does not duplicate the title in the header name when a logo is shown", () => {
    renderWithProviders(
      <IntegrationSectionCard
        title="TMDB"
        description="Configure TMDB"
        enabled={false}
        loading={false}
        saving={false}
        logoUrl="https://example.com/tmdb.png"
        onEnabledChange={vi.fn()}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      >
        <p>card body</p>
      </IntegrationSectionCard>,
    );
    expect(
      screen.getByRole("button", { name: "TMDB Configure TMDB" }),
    ).toBeInTheDocument();
  });

  it("gives two cards distinct control names and panel ids", () => {
    renderWithProviders(
      <>
        <IntegrationSectionCard
          title="TMDB"
          description="Configure TMDB"
          enabled={false}
          loading={false}
          saving={false}
          onEnabledChange={vi.fn()}
          onSave={vi.fn()}
          onCancel={vi.fn()}
        >
          <p>tmdb body</p>
        </IntegrationSectionCard>
        <IntegrationSectionCard
          title="Jellyfin"
          description="Configure Jellyfin"
          enabled
          loading={false}
          saving={false}
          onEnabledChange={vi.fn()}
          onSave={vi.fn()}
          onCancel={vi.fn()}
        >
          <p>jellyfin body</p>
        </IntegrationSectionCard>
      </>,
    );

    expect(
      screen.getByRole("switch", {
        name: "settings.integrations.enable name:TMDB",
      }),
    ).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByRole("switch", {
        name: "settings.integrations.enable name:Jellyfin",
      }),
    ).toHaveAttribute("aria-checked", "true");

    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.integrations.expand name:TMDB",
      }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "settings.integrations.expand name:Jellyfin",
      }),
    );
    const tmdbPanel = screen
      .getByRole("button", {
        name: "settings.integrations.collapse name:TMDB",
      })
      .getAttribute("aria-controls");
    const jellyfinPanel = screen
      .getByRole("button", {
        name: "settings.integrations.collapse name:Jellyfin",
      })
      .getAttribute("aria-controls");
    expect(tmdbPanel).toBeTruthy();
    expect(jellyfinPanel).toBeTruthy();
    expect(tmdbPanel).not.toBe(jellyfinPanel);
  });
});
