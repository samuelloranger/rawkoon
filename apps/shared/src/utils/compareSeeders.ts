/** Tie-break for equally scored releases: most seeders first, unknown counts last. */
export function compareSeeders(
  a: number | null | undefined,
  b: number | null | undefined,
): number {
  return (b ?? -1) - (a ?? -1);
}
