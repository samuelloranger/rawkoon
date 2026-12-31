/** Accent-free text using compatibility decomposition ("Amélie" → "Amelie", "ﬁ" → "fi"). */
export function stripDiacritics(value: string): string {
  return value.normalize("NFKD").replace(/\p{Mn}/gu, "");
}

/** Lowercased, accent-free text with ligatures and stroked letters spelled out. */
export function foldText(value: string): string {
  return stripDiacritics(value)
    .toLowerCase()
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae")
    .replace(/ø/g, "o")
    .replace(/ß/g, "ss")
    .replace(/đ/g, "d")
    .replace(/ł/g, "l");
}

/** `foldText` with every run of punctuation or symbols collapsed to one space. */
export function foldTitle(value: string): string {
  return foldText(value)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
