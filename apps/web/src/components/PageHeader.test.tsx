import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { PageHeader } from "@/components/PageHeader";

// Regression guard for #517: a 120-character shelf name (a valid input)
// overflowed the desktop header and pushed the actions off-screen. The
// desktop title column must be able to shrink below the title's min-content
// width, the title must wrap, and the actions must keep their size — the
// same pattern SettingsPageHeader already uses. The mobile branch already
// truncated correctly; only the desktop branch was missing it.
describe("PageHeader long titles", () => {
  const longTitle = `QA Long Shelf 2 ${"W".repeat(105)}`;

  it("lets the desktop title shrink and wrap instead of pushing actions out", () => {
    render(
      <PageHeader
        title={longTitle}
        subtitle="12 titles"
        actions={<button type="button">Add titles</button>}
      />,
    );

    const headings = screen.getAllByRole("heading", { name: longTitle });
    const desktopHeading = headings.find((h) =>
      h.className.includes("text-3xl"),
    );
    expect(desktopHeading).toBeDefined();
    expect(desktopHeading?.className).toContain("break-words");

    const titleColumn = desktopHeading?.parentElement;
    expect(titleColumn?.className).toContain("min-w-0");
    expect(titleColumn?.className).toContain("flex-1");

    const subtitle = titleColumn?.querySelector("p");
    expect(subtitle?.className).toContain("break-words");

    // Actions render in both branches; the desktop one sits in the
    // shrink-0 container next to the title column.
    const actionButtons = screen.getAllByRole("button", {
      name: "Add titles",
    });
    const desktopActions = actionButtons.find((b) =>
      b.parentElement?.className.includes("shrink-0"),
    );
    expect(desktopActions).toBeDefined();
  });
});
