import { describe, expect, it } from "vitest";
import {
  draftFromRule,
  ruleFromDraft,
  ruleLabel,
  ruleSentence,
} from "./ruleDraft";
import type { Translate } from "@/lib/i18n/types";

// Cast because a hand-written stub cannot satisfy TFunction's overloads.
const t = ((key: string, opts?: Record<string, unknown>) =>
  `${key}${opts ? JSON.stringify(opts) : ""}`) as unknown as Translate;

describe("rule drafts", () => {
  it("prefers days when the minutes divide evenly", () => {
    expect(draftFromRule({ ratio: 1, seed_time_mins: 4320 })).toEqual({
      ratio: "1",
      time: "3",
      unit: "days",
    });
    expect(draftFromRule({ ratio: null, seed_time_mins: 90 })).toEqual({
      ratio: "",
      time: "1.5",
      unit: "hours",
    });
  });
  it("parses empty fields as no target and rejects garbage", () => {
    expect(ruleFromDraft({ ratio: "", time: "", unit: "days" })).toEqual({
      ratio: null,
      seed_time_mins: null,
    });
    expect(ruleFromDraft({ ratio: "1.5", time: "2", unit: "days" })).toEqual({
      ratio: 1.5,
      seed_time_mins: 2880,
    });
    expect(ruleFromDraft({ ratio: "abc", time: "", unit: "days" })).toBeNull();
    expect(ruleFromDraft({ ratio: "-1", time: "", unit: "days" })).toBeNull();
  });
});

describe("ruleSentence", () => {
  it("covers all four combinations", () => {
    expect(ruleSentence({ ratio: 1, seed_time_mins: 4320 }, t)).toContain(
      "settings.seeding.sentence.both",
    );
    expect(ruleSentence({ ratio: 1, seed_time_mins: null }, t)).toContain(
      "settings.seeding.sentence.ratio",
    );
    expect(ruleSentence({ ratio: null, seed_time_mins: 60 }, t)).toContain(
      "settings.seeding.sentence.time",
    );
    expect(ruleSentence({ ratio: null, seed_time_mins: null }, t)).toBe(
      "settings.seeding.sentence.none",
    );
  });
});

describe("ruleLabel", () => {
  it("is a short, punctuation-free label for list rows", () => {
    expect(ruleLabel({ ratio: 10, seed_time_mins: null }, t)).toBe(
      'settings.seeding.label.ratio{"ratio":"10.0"}',
    );
    expect(ruleLabel({ ratio: null, seed_time_mins: null }, t)).toBe(
      "settings.seeding.label.none",
    );
  });

  it("includes the time target when there is one", () => {
    expect(ruleLabel({ ratio: 2, seed_time_mins: 1440 * 7 }, t)).toBe(
      'settings.seeding.label.both{"ratio":"2.0","time":"settings.seeding.days{\\"count\\":7}"}',
    );
    expect(ruleLabel({ ratio: null, seed_time_mins: 1440 }, t)).toBe(
      'settings.seeding.label.time{"time":"settings.seeding.days{\\"count\\":1}"}',
    );
  });
});
