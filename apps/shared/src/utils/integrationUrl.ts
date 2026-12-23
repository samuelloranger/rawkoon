export const normalizeUrl = (value: string): string =>
  value.trim().replace(/\/+$/, "");
