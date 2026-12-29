import { describe, it, expect, mock } from "bun:test";
import { fakeKysely } from "../../../test/mocks/kysely";

const metric = {
  calls: 4,
  ok: 3,
  invalid_pick: 1,
  rate_limited: 0,
  error: 0,
  budget_skipped: 3,
  agreement_checked: 2,
  agreed: 1,
  input_tokens: 2_000_000,
  output_tokens: 1_000_000,
  total_tokens: 3_000_000,
  avg_duration_ms: 400,
  p50_duration_ms: 350,
  p95_duration_ms: 900,
};

function answer({ sql }: { sql: string }): unknown[] {
  if (sql.includes("FROM download_history")) {
    return [
      { ai_picked: true, total: 10, completed: 7, failed: 1, active: 2 },
      { ai_picked: false, total: 5, completed: 5, failed: 0, active: 0 },
    ];
  }
  if (sql.includes("date_trunc")) {
    return [
      {
        day: "2026-10-06",
        calls: 4,
        errors: 1,
        rate_limited: 2,
        budget_skipped: 3,
        input_tokens: 2_000_000,
        output_tokens: 1_000_000,
        total_tokens: 3_000_000,
      },
    ];
  }
  if (sql.includes("GROUP BY feature"))
    return [{ feature: "release_pick_rss", ...metric }];
  if (sql.includes("GROUP BY trigger")) return [{ trigger: "rss", ...metric }];
  if (sql.includes("GROUP BY model")) return [{ model: "m", ...metric }];
  if (sql.includes('from "library_media"'))
    return [{ id: 9, title: "A Movie", type: "movie" }];
  if (sql.includes('from "book_editions"')) return [];
  if (sql.includes('from "ai_calls"') && sql.includes("count(*)"))
    return [{ n: 1 }];
  if (sql.includes('from "ai_calls"')) return [listRow];
  return [metric];
}

const listRow = {
  id: 2,
  feature: "release_pick_interactive",
  model: "m",
  structured: true,
  status: "ok",
  error: null,
  input_tokens: 1_000_000,
  output_tokens: 0,
  total_tokens: 1_000_000,
  duration_ms: 120,
  media_id: 9,
  book_edition_id: null,
  trigger: "interactive",
  classic_title: "Other",
  agreed_with_classic: false,
  picked_title: "Release",
  reasoning: "why",
  created_at: new Date("2026-10-06T12:00:00Z"),
};

const { db } = fakeKysely(answer);
mock.module("@rawkoon/api/db/kysely", () => ({ db }));

const { getAiStats, listAiCalls, estimateCost, METRIC_COLUMNS } = await import(
  "@rawkoon/api/services/aiProvider/usageStats"
);

const now = new Date("2026-10-06T15:00:00Z");

describe("estimateCost", () => {
  it("is null with no prices and per-million otherwise", () => {
    expect(estimateCost(10, 10, {})).toBeNull();
    expect(estimateCost(2_000_000, 1_000_000, { input: 0.5, output: 1 })).toBe(
      2,
    );
  });
});

describe("getAiStats", () => {
  it("aggregates totals, per-feature, per-model, grabs and zero-filled days", async () => {
    const stats = await getAiStats(7, { input: 0.5, output: 1 }, now);

    expect(stats.totals).toMatchObject({
      calls: 4,
      ok: 3,
      success_rate: 0.75,
      p95_duration_ms: 900,
      estimated_cost: 2,
    });
    expect(stats.by_feature[0]).toMatchObject({
      feature: "release_pick_rss",
      estimated_cost: 2,
    });
    expect(stats.by_model[0]?.model).toBe("m");
    expect(stats.by_trigger[0]).toMatchObject({
      trigger: "rss",
      agreement_rate: 0.5,
    });
    expect(stats.totals.agreement_rate).toBe(0.5);
    expect(stats.daily[6]?.rate_limited).toBe(2);
    expect(stats.daily).toHaveLength(7);
    expect(stats.daily[0]).toMatchObject({ date: "2026-09-30", calls: 0 });
    expect(stats.daily[6]).toMatchObject({
      date: "2026-10-06",
      calls: 4,
      errors: 1,
      estimated_cost: 2,
    });
    expect(stats.grabs.ai).toEqual({
      total: 10,
      completed: 7,
      failed: 1,
      active: 2,
    });
    expect(stats.grabs.classic.total).toBe(5);
    expect(stats.prices_configured).toBe(true);
  });

  it("reports budget_skipped separately and today's spend against the budget", async () => {
    const stats = await getAiStats(7, { input: 0.5, output: 1 }, now, 5);
    expect(stats.totals.budget_skipped).toBe(3);
    expect(stats.by_feature[0]?.budget_skipped).toBe(3);
    expect(stats.daily[6]?.budget_skipped).toBe(3);
    expect(stats.today_spend).toBe(2);
    expect(stats.daily_budget_usd).toBe(5);
  });

  it("keeps budget_skipped rows out of calls, success rate and latency", () => {
    const sql = METRIC_COLUMNS.compile(db).sql;
    expect(sql).toContain(
      "FILTER (WHERE status <> 'budget_skipped'))::float8 AS calls",
    );
    expect(sql).toContain(
      "(avg(duration_ms) FILTER (WHERE status <> 'budget_skipped'))",
    );
    expect(sql).toContain(
      "ORDER BY duration_ms) FILTER (WHERE status <> 'budget_skipped'))::float8 AS p50_duration_ms",
    );
    expect(sql).toContain(
      "ORDER BY duration_ms) FILTER (WHERE status <> 'budget_skipped'))::float8 AS p95_duration_ms",
    );
  });

  it("reports a null cost when no prices are set", async () => {
    const stats = await getAiStats(30, {}, now);
    expect(stats.totals.estimated_cost).toBeNull();
    expect(stats.prices_configured).toBe(false);
    expect(stats.daily).toHaveLength(30);
  });
});

describe("listAiCalls", () => {
  it("joins the media title and prices each row", async () => {
    const res = await listAiCalls({
      page: 1,
      pageSize: 25,
      prices: { input: 2 },
    });
    expect(res.total).toBe(1);
    expect(res.calls[0]).toMatchObject({
      media_title: "A Movie",
      media_type: "movie",
      trigger: "interactive",
      agreed_with_classic: false,
      book_title: null,
      estimated_cost: 2,
      created_at: "2026-10-06T12:00:00.000Z",
    });
  });
});
