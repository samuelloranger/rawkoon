export type ByteCount = number | string | bigint | null | undefined;

const SIZE_UNITS = {
  en: {
    byte: "byte",
    bytes: "bytes",
    zero: "Zero KB",
    units: ["KB", "MB", "GB", "TB", "PB"],
  },
  fr: {
    byte: "octet",
    bytes: "octets",
    zero: "Zéro Ko",
    units: ["Ko", "Mo", "Go", "To", "Po"],
  },
} as const;
/** Fraction digits per unit, from KB up, as Apple's adaptive file sizes use them. */
const SIZE_DIGITS = [0, 1, 2, 2, 2];

function toNumber(bytes: ByteCount): number {
  return bytes == null ? Number.NaN : Number(bytes);
}

/** Positive finite byte count, or null for blank, invalid or non-positive values. */
export function parseByteCount(bytes: ByteCount): number | null {
  if (bytes == null || bytes === "") return null;
  const n = toNumber(bytes);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Localized decimal file size, matching the iOS app (ByteCountFormatter, .file style):
 * 1 KB = 1000 bytes, "Zero KB", whole bytes below 1 KB, then 0/1/2 decimals
 * for KB/MB/GB+, trailing zeros dropped.
 */
export function formatFileSize(bytes: ByteCount, language = "en"): string {
  const lang = language.startsWith("fr") ? "fr" : "en";
  const names = SIZE_UNITS[lang];
  const n = toNumber(bytes);
  if (!Number.isFinite(n) || n <= 0) return names.zero;
  if (n < 1000) {
    const whole = Math.round(n);
    return `${whole} ${whole === 1 ? names.byte : names.bytes}`;
  }
  let index = Math.min(
    Math.floor(Math.log10(n) / 3) - 1,
    names.units.length - 1,
  );
  let value = n / 1000 ** (index + 1);
  // Rounding can carry into the next unit: 999,999 bytes shows as "1 MB".
  const factor = 10 ** SIZE_DIGITS[index];
  if (
    Math.round(value * factor) / factor >= 1000 &&
    index < names.units.length - 1
  ) {
    index += 1;
    value = n / 1000 ** (index + 1);
  }
  const number = new Intl.NumberFormat(lang === "fr" ? "fr-CA" : "en-CA", {
    maximumFractionDigits: SIZE_DIGITS[index],
    useGrouping: false,
  }).format(value);
  return `${number} ${names.units[index]}`;
}

/** Binary size for technical diagnostics (1 KB = 1024 bytes, one decimal). */
export function formatBinarySize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${value.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}
