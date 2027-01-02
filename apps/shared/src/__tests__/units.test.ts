import { describe, expect, it } from "bun:test";
import {
  DAY_MS,
  GIB,
  HOUR_MS,
  KIB,
  MIB,
  MINUTE_MS,
  SECOND_MS,
  WEEK_MS,
} from "../units";

describe("units", () => {
  it("keeps the duration ladder exact", () => {
    expect(SECOND_MS).toBe(1000);
    expect(MINUTE_MS).toBe(60_000);
    expect(HOUR_MS).toBe(3_600_000);
    expect(DAY_MS).toBe(86_400_000);
    expect(WEEK_MS).toBe(604_800_000);
  });

  it("keeps the binary size ladder exact", () => {
    expect(KIB).toBe(1024);
    expect(MIB).toBe(1_048_576);
    expect(GIB).toBe(1_073_741_824);
  });
});
