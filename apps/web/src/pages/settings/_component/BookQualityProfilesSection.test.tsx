import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/test-utils/render";
import type { BookQualityProfile } from "@rawkoon/shared/types";

// Same latent copy of #518: the book quality profile row had the identical
// untruncated name <p> as QualityProfilesTab.
const longName = `QA Long Book Profile ${"Z".repeat(160)}`;

const profile: BookQualityProfile = {
  id: 1,
  name: longName,
  kind: "ebook",
  allowed_formats: [],
  cutoff_format: null,
  prefer_retail: true,
  max_size_mb: null,
  min_seeders: 0,
  min_audio_bitrate: null,
  preferred_languages: [],
  prioritized_trackers: [],
  prefer_tracker_over_quality: false,
  created_at: "2026-12-17T00:00:00Z",
  updated_at: "2026-12-17T00:00:00Z",
};

vi.mock("@/pages/books/_hooks/useBooks", () => ({
  useBookQualityProfiles: () => ({
    data: { profiles: [profile] },
    isLoading: false,
    error: null,
  }),
  useDeleteBookQualityProfile: () => ({ mutateAsync: vi.fn() }),
}));

import { BookQualityProfilesSection } from "./BookQualityProfilesSection";

describe("BookQualityProfilesSection long profile names", () => {
  it("truncates the name inside its row and keeps the full name as tooltip", () => {
    renderWithProviders(<BookQualityProfilesSection />);

    const name = screen.getByText(longName);
    expect(name.className).toContain("min-w-0");
    expect(name.className).toContain("truncate");
    // flex-1 has a zero basis: the badges would keep the line and squeeze the name away.
    expect(name.className).not.toContain("flex-1");
    expect(name).toHaveAttribute("title", longName);

    const kindBadge = screen.getByText(
      "settings.bookQualityProfiles.kinds.ebook",
    );
    expect(kindBadge.className).toContain("shrink-0");
  });
});
