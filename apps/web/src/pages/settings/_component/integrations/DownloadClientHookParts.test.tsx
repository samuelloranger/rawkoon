import { describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { renderWithProviders } from "@/test-utils/render";
import { ScriptCollapse } from "./DownloadClientHookParts";

describe("ScriptCollapse disclosure wiring", () => {
  it("exposes aria-expanded and controls its panel", () => {
    const onToggle = vi.fn();
    const { rerender } = renderWithProviders(
      <ScriptCollapse
        title="Deluge script"
        open={false}
        onToggle={onToggle}
        disabled={false}
        script="echo hi"
        step1="first"
        step2="second"
      />,
    );
    const button = screen.getByRole("button", { name: "Deluge script" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("first")).not.toBeInTheDocument();

    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(
      <ScriptCollapse
        title="Deluge script"
        open
        onToggle={onToggle}
        disabled={false}
        script="echo hi"
        step1="first"
        step2="second"
      />,
    );
    const openButton = screen.getByRole("button", { name: "Deluge script" });
    expect(openButton).toHaveAttribute("aria-expanded", "true");
    const panelId = openButton.getAttribute("aria-controls");
    expect(panelId).toBeTruthy();
    expect(document.getElementById(panelId ?? "")).toContainElement(
      screen.getByText("first"),
    );
  });
});
