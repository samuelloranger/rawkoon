import type { InteractiveReleaseItem } from "@rawkoon/shared/types";

const VARIANT_ORDER = [
  "VFF",
  "VFI",
  "VFQ",
  "VF2",
  "TRUEFRENCH",
  "VF",
  "FRENCH",
] as const;

function normalizeTitle(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function formatEpisodeTag(release: InteractiveReleaseItem): {
  kind: "complete" | "seasonPack" | "episode" | "none";
  label: string | null;
} {
  if (release.is_complete_series) return { kind: "complete", label: null };
  const s = release.parsed_structure;
  if (s?.season != null) {
    const seasonCode = `S${String(s.season).padStart(2, "0")}`;
    if (s.episodes.length === 1) {
      return {
        kind: "episode",
        label: `${seasonCode}E${String(s.episodes[0]).padStart(2, "0")}`,
      };
    }
    if (s.episodes.length > 1) {
      const first = String(s.episodes[0]).padStart(2, "0");
      const last = String(s.episodes[s.episodes.length - 1]).padStart(2, "0");
      return {
        kind: "episode",
        label: `${seasonCode}E${first}–E${last}`,
      };
    }
    return { kind: "seasonPack", label: seasonCode };
  }
  if (release.is_season_pack) return { kind: "seasonPack", label: null };
  return { kind: "none", label: null };
}

export function formatLanguageLabel(
  release: InteractiveReleaseItem,
): string | null {
  const flags = (release.parsed_quality?.audio_flags ?? []).map((f) =>
    f.toUpperCase(),
  );
  if (flags.length > 0) {
    const hasMulti = flags.includes("MULTI");
    const variants = VARIANT_ORDER.filter(
      (v) =>
        flags.includes(v) && !(v === "TRUEFRENCH" && flags.includes("VFF")),
    );
    if (variants.length > 0) {
      const joined = variants.join("/");
      return hasMulti ? `MULTi ${joined}` : joined;
    }
    if (hasMulti) return "MULTi";
    if (flags.includes("VOSTFR")) return "VOSTFR";
    if (flags.includes("VFSTFR")) return "VFSTFR";
  }
  if (release.language_fallback_tag) return release.language_fallback_tag;
  if (release.languages.length > 0) return release.languages.join(", ");
  return null;
}

export function formatAudioSpec(
  release: InteractiveReleaseItem,
): string | null {
  const q = release.parsed_quality;
  if (!q) return null;
  const ch = q.audio_channels === "stereo" ? "2.0" : q.audio_channels;
  const parts = [q.audio, ch].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : null;
}

export function formatQualityPrimary(
  release: InteractiveReleaseItem,
): string | null {
  const q = release.parsed_quality;
  if (!q) return null;
  const parts: string[] = [];
  if (q.resolution) parts.push(`${q.resolution}p`);
  if (q.hdr) parts.push(q.hdr === "Dolby Vision" ? "DV" : q.hdr);
  return parts.length > 0 ? parts.join(" ") : null;
}

export function formatQualitySecondary(
  release: InteractiveReleaseItem,
): string | null {
  const q = release.parsed_quality;
  if (!q) return null;
  const parts: string[] = [];
  if (q.source) parts.push(q.source);
  if (q.codec) parts.push(q.codec);
  if (q.streaming) parts.push(q.streaming);
  if (q.is_proper) parts.push("PROPER");
  if (q.edition && q.edition !== "Intégrale") parts.push(q.edition);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** True when the parsed release title differs from the searched query (e.g. English alias). */
export function getReleaseAlias(
  release: InteractiveReleaseItem,
  searchQuery?: string | null,
): string | null {
  const clean = release.parsed_structure?.title?.trim();
  if (!clean) return null;
  if (!searchQuery?.trim()) return null;
  const normClean = normalizeTitle(clean);
  const normQuery = normalizeTitle(searchQuery);
  if (!normClean || !normQuery || normClean === normQuery) return null;
  if (normClean.includes(normQuery) || normQuery.includes(normClean)) {
    return null;
  }
  const year = release.parsed_structure?.year;
  return year ? `${clean} (${year})` : clean;
}

export type ReleaseHintKind = "smallest" | "mostSeeders";

/** Marks the lightest or best-seeded release among at least two comparable rows. */
export function computeReleaseHints(
  releases: InteractiveReleaseItem[],
  excludeGuid?: string | null,
): Map<string, ReleaseHintKind> {
  const hints = new Map<string, ReleaseHintKind>();
  const eligible = releases.filter((r) => !r.rejected || r.language_fallback);
  if (eligible.length < 2) return hints;

  let smallest: InteractiveReleaseItem | null = null;
  for (const r of eligible) {
    if (r.size_bytes == null || r.size_bytes <= 0) continue;
    if (!smallest || r.size_bytes < (smallest.size_bytes ?? Infinity)) {
      smallest = r;
    }
  }

  let topSeed: InteractiveReleaseItem | null = null;
  for (const r of eligible) {
    if (r.seeders == null || r.seeders <= 0) continue;
    if (!topSeed || r.seeders > (topSeed.seeders ?? -1)) {
      topSeed = r;
    }
  }

  const sizes = new Set(
    eligible.map((r) => r.size_bytes).filter((v) => v != null && v > 0),
  );
  if (smallest && sizes.size > 1 && smallest.guid !== excludeGuid) {
    hints.set(smallest.guid, "smallest");
  }

  const seeds = new Set(
    eligible.map((r) => r.seeders).filter((v) => v != null && v > 0),
  );
  if (
    topSeed &&
    seeds.size > 1 &&
    topSeed.guid !== excludeGuid &&
    !hints.has(topSeed.guid)
  ) {
    hints.set(topSeed.guid, "mostSeeders");
  }

  return hints;
}
