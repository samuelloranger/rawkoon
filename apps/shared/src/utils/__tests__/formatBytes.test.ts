import { describe, expect, it } from "bun:test";
import { formatBinarySize, formatFileSize, parseByteCount } from "..";

describe("formatFileSize", () => {
  it("uses decimal units localized like iOS", () => {
    expect(formatFileSize(0, "en")).toBe("Zero KB");
    expect(formatFileSize(1, "en")).toBe("1 byte");
    expect(formatFileSize(1500, "en")).toBe("2 KB");
    expect(formatFileSize(999_999, "en")).toBe("1 MB");
    expect(formatFileSize(1_234_567_890, "en")).toBe("1.23 GB");
    expect(formatFileSize("1500000000", "en")).toBe("1.5 GB");
    expect(formatFileSize(1_234_000_000_000n, "en")).toBe("1.23 TB");
    expect(formatFileSize(1_234_567, "fr")).toBe("1,2 Mo");
    expect(formatFileSize(null, "en")).toBe("Zero KB");
  });
});

describe("formatBinarySize", () => {
  it("uses binary units for diagnostics", () => {
    expect(formatBinarySize(512)).toBe("512 B");
    expect(formatBinarySize(1024 ** 3)).toBe("1.0 GB");
    expect(formatBinarySize(12 * 1024 ** 3)).toBe("12.0 GB");
  });
});

describe("parseByteCount", () => {
  it("accepts positive finite numbers and numeric strings", () => {
    expect(parseByteCount("2048")).toBe(2048);
    expect(parseByteCount(10n)).toBe(10);
    expect(parseByteCount("0")).toBeNull();
    expect(parseByteCount("abc")).toBeNull();
    expect(parseByteCount(null)).toBeNull();
  });
});
