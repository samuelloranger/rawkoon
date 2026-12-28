import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { InteractiveReleaseItem } from "@rawkoon/shared/types";
import { ReleaseCard } from "./ReleaseCard";
import type { Translate } from "@/lib/i18n/types";

// Cast because a hand-written stub cannot satisfy TFunction's overloads.
const t = ((key: string, params?: Record<string, unknown>) =>
  params ? `${key}:${JSON.stringify(params)}` : key) as unknown as Translate;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t, i18n: { language: "en" } }),
}));

function release(
  extra: Partial<InteractiveReleaseItem> = {},
): InteractiveReleaseItem {
  return {
    guid: "g",
    title: "Film 2024 1080p",
    indexer: "idx",
    indexer_id: 1,
    languages: [],
    protocol: "torrent",
    size_bytes: 1e9,
    age: 1,
    seeders: 5,
    leechers: 1,
    rejected: false,
    rejection_reason: null,
    info_url: null,
    source: "jackett",
    download_url: "magnet:?xt=1",
    ...extra,
  };
}

function renderCard(
  r: InteractiveReleaseItem,
  props: Partial<Parameters<typeof ReleaseCard>[0]> = {},
) {
  const onBlock = vi.fn();
  const onDownload = vi.fn();
  const view = render(
    <ReleaseCard
      release={r}
      onDownload={onDownload}
      onBlock={onBlock}
      isDownloading={false}
      isBusy={false}
      t={t}
      {...props}
    />,
  );
  return { onBlock, onDownload, ...view };
}

describe("ReleaseCard actions", () => {
  it("keeps Block out of the row and inside the more-actions menu", async () => {
    const { onBlock, onDownload } = renderCard(release());
    expect(screen.queryByText("medias.interactive.block")).toBeNull();

    fireEvent.click(screen.getByText("medias.interactive.download"));
    expect(onDownload).toHaveBeenCalledOnce();

    fireEvent.click(
      screen.getByRole("button", { name: "medias.interactive.moreActions" }),
    );
    fireEvent.click(await screen.findByText("medias.interactive.block"));
    expect(onBlock).toHaveBeenCalledOnce();
  });

  it("offers the score breakdown from the menu", async () => {
    renderCard(
      release({
        quality_score: 10,
        score_breakdown: {
          rejected: false,
          total: 10,
          components: [{ code: "resolution_tier", value: 10 }],
          matched_formats: [],
        },
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "medias.interactive.moreActions" }),
    );
    fireEvent.click(await screen.findByText("customFormats.scoreBreakdown"));
    expect((await screen.findAllByText("+10")).length).toBeGreaterThan(0);
  });

  it("says in plain words why a rejected row was rejected", () => {
    renderCard(
      release({
        rejected: true,
        quality_rejection_reasons: ["resolution_above_cutoff"],
      }),
      { profileName: "HD 1080p" },
    );
    expect(
      screen.getByText(
        'scoring.reject.resolutionAboveCutoff:{"profile":"HD 1080p"}',
      ),
    ).toBeTruthy();
  });

  it("names the profile and the reasons on the best match", () => {
    renderCard(
      release({
        languages: ["VFQ"],
        parsed_quality: {
          resolution: 1080,
          source: "BluRay",
          codec: null,
          hdr: null,
        },
      }),
      { variant: "best", profileName: "HD 1080p" },
    );
    expect(
      screen.getByText(
        'medias.interactive.bestMatch.title:{"profile":"HD 1080p"}',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'medias.interactive.bestMatch.reasonQuality:{"quality":"1080p BluRay"}',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'medias.interactive.bestMatch.reasonSeeders:{"count":5}',
      ),
    ).toBeTruthy();
  });
});

describe("ReleaseCard replace", () => {
  it("asks for a second tap before replacing a running download", () => {
    const { onDownload } = renderCard(release(), { replaceRunning: true });
    fireEvent.click(screen.getByText("medias.interactive.replace"));
    expect(onDownload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("medias.interactive.replaceConfirm"));
    expect(onDownload).toHaveBeenCalledOnce();
  });
});

describe("ReleaseCard replace without a URL", () => {
  it("disables Replace and says why for a token-only release", () => {
    const { onDownload } = renderCard(
      release({ download_url: undefined, download_token: "tok" }),
      { replaceRunning: true },
    );
    const button = screen.getByRole("button", {
      name: "medias.interactive.replace",
    });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(
      screen.getAllByText("medias.interactive.replaceUnavailable").length,
    ).toBeGreaterThan(0);
    fireEvent.click(button);
    expect(onDownload).not.toHaveBeenCalled();
  });
});

describe("ReleaseCard breakable title", () => {
  it("inserts break opportunities after hyphens as well as dots", () => {
    const { container } = renderCard(
      release({ title: "Film-2024.1080p.WEB-GRP" }),
    );
    // Hyphens: after "Film-" and "WEB-"; dots: after "2024." and "1080p."
    expect(container.querySelectorAll("wbr").length).toBeGreaterThanOrEqual(4);
    expect(container.textContent).toContain("Film-2024.1080p.WEB-GRP");
  });
});
