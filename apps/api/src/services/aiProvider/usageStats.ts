import { param } from "@prisma/orm-postgres/runtime";
import { db } from "@rawkoon/api/db/client";
import type {
  AiCallEntry,
  AiCallsResponse,
  AiCallStatus,
  AiDailyStats,
  AiGrabOutcome,
  AiStatsResponse,
  AiUsageMetrics,
} from "@rawkoon/shared/types";

export type AiPrices = { input?: number; output?: number };

type MetricsRow = {
  calls: number;
  ok: number;
  invalid_pick: number;
  rate_limited: number;
  error: number;
  budget_skipped: number;
  agreement_checked: number;
  agreed: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  avg_duration_ms: number | null;
  p50_duration_ms: number | null;
  p95_duration_ms: number | null;
};

const DAY_MS = 86_400_000;

export function estimateCost(
  inputTokens: number,
  outputTokens: number,
  prices: AiPrices,
): number | null {
  if (prices.input == null && prices.output == null) return null;
  return (
    (inputTokens * (prices.input ?? 0) + outputTokens * (prices.output ?? 0)) /
    1_000_000
  );
}

function toMetrics(row: MetricsRow, prices: AiPrices): AiUsageMetrics {
  return {
    calls: row.calls,
    ok: row.ok,
    invalid_pick: row.invalid_pick,
    rate_limited: row.rate_limited,
    error: row.error,
    budget_skipped: row.budget_skipped,
    agreement_checked: row.agreement_checked,
    agreement_rate:
      row.agreement_checked > 0 ? row.agreed / row.agreement_checked : null,
    success_rate: row.calls > 0 ? row.ok / row.calls : 0,
    input_tokens: row.input_tokens,
    output_tokens: row.output_tokens,
    total_tokens: row.total_tokens,
    avg_duration_ms: row.avg_duration_ms,
    p50_duration_ms: row.p50_duration_ms,
    p95_duration_ms: row.p95_duration_ms,
    estimated_cost: estimateCost(row.input_tokens, row.output_tokens, prices),
  };
}

const EMPTY_ROW: MetricsRow = {
  calls: 0,
  ok: 0,
  invalid_pick: 0,
  rate_limited: 0,
  error: 0,
  budget_skipped: 0,
  agreement_checked: 0,
  agreed: 0,
  input_tokens: 0,
  output_tokens: 0,
  total_tokens: 0,
  avg_duration_ms: null,
  p50_duration_ms: null,
  p95_duration_ms: null,
};

// float8 casts keep Postgres bigint/numeric out of JSON as BigInt or strings.
const metric = {
  calls: db.raw
    .sql`(count(*) FILTER (WHERE status <> 'budget_skipped'))::float8`.returns(
    "pg/float8@1",
  ),
  ok: db.raw.sql`(count(*) FILTER (WHERE status = 'ok'))::float8`.returns(
    "pg/float8@1",
  ),
  invalid_pick: db.raw
    .sql`(count(*) FILTER (WHERE status = 'invalid_pick'))::float8`.returns(
    "pg/float8@1",
  ),
  rate_limited: db.raw
    .sql`(count(*) FILTER (WHERE status = 'rate_limited'))::float8`.returns(
    "pg/float8@1",
  ),
  error: db.raw.sql`(count(*) FILTER (WHERE status = 'error'))::float8`.returns(
    "pg/float8@1",
  ),
  budget_skipped: db.raw
    .sql`(count(*) FILTER (WHERE status = 'budget_skipped'))::float8`.returns(
    "pg/float8@1",
  ),
  agreement_checked: db.raw
    .sql`(count(*) FILTER (WHERE agreed_with_classic IS NOT NULL))::float8`.returns(
    "pg/float8@1",
  ),
  agreed: db.raw
    .sql`(count(*) FILTER (WHERE agreed_with_classic))::float8`.returns(
    "pg/float8@1",
  ),
  input_tokens: db.raw.sql`coalesce(sum(input_tokens), 0)::float8`.returns(
    "pg/float8@1",
  ),
  output_tokens: db.raw.sql`coalesce(sum(output_tokens), 0)::float8`.returns(
    "pg/float8@1",
  ),
  total_tokens: db.raw.sql`coalesce(sum(total_tokens), 0)::float8`.returns(
    "pg/float8@1",
  ),
  avg_duration_ms: db.raw
    .sql`(avg(duration_ms) FILTER (WHERE status <> 'budget_skipped'))::float8`.returns(
    { codecId: "pg/float8@1", nullable: true },
  ),
  p50_duration_ms: db.raw
    .sql`(percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE status <> 'budget_skipped'))::float8`.returns(
    { codecId: "pg/float8@1", nullable: true },
  ),
  p95_duration_ms: db.raw
    .sql`(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE status <> 'budget_skipped'))::float8`.returns(
    { codecId: "pg/float8@1", nullable: true },
  ),
};

const metricRow = {
  calls: "pg/float8@1",
  ok: "pg/float8@1",
  invalid_pick: "pg/float8@1",
  rate_limited: "pg/float8@1",
  error: "pg/float8@1",
  budget_skipped: "pg/float8@1",
  agreement_checked: "pg/float8@1",
  agreed: "pg/float8@1",
  input_tokens: "pg/float8@1",
  output_tokens: "pg/float8@1",
  total_tokens: "pg/float8@1",
  avg_duration_ms: { codecId: "pg/float8@1", nullable: true },
  p50_duration_ms: { codecId: "pg/float8@1", nullable: true },
  p95_duration_ms: { codecId: "pg/float8@1", nullable: true },
} as const;

function zeroFilledDays(
  days: number,
  rows: Array<{
    day: string;
    calls: number;
    errors: number;
    rate_limited: number;
    budget_skipped: number;
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
  }>,
  prices: AiPrices,
  now: Date,
): AiDailyStats[] {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const out: AiDailyStats[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(today - i * DAY_MS).toISOString().slice(0, 10);
    const row = byDay.get(date);
    out.push({
      date,
      calls: row?.calls ?? 0,
      errors: row?.errors ?? 0,
      rate_limited: row?.rate_limited ?? 0,
      budget_skipped: row?.budget_skipped ?? 0,
      total_tokens: row?.total_tokens ?? 0,
      estimated_cost: estimateCost(
        row?.input_tokens ?? 0,
        row?.output_tokens ?? 0,
        prices,
      ),
    });
  }
  return out;
}

type GrabRow = {
  ai_picked: boolean;
  total: number;
  completed: number;
  failed: number;
  active: number;
};

function toGrabOutcome(row: GrabRow | undefined): AiGrabOutcome {
  return {
    total: row?.total ?? 0,
    completed: row?.completed ?? 0,
    failed: row?.failed ?? 0,
    active: row?.active ?? 0,
  };
}

export async function getAiStats(
  days: number,
  prices: AiPrices,
  now = new Date(),
  dailyBudgetUsd: number | null = null,
): Promise<AiStatsResponse> {
  // Window starts at the first zero-filled day so the chart and totals agree.
  const startOfToday = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  const since = new Date(startOfToday - (days - 1) * DAY_MS);

  const sinceParam = param(since, { codecId: "pg/timestamp-date@1" });
  const [totals, byFeature, byModel, byTrigger, daily, grabs] =
    await Promise.all([
      db.query(
        db.raw.sql`
      SELECT ${metric.calls} AS calls, ${metric.ok} AS ok, ${metric.invalid_pick} AS invalid_pick, ${metric.rate_limited} AS rate_limited, ${metric.error} AS error, ${metric.budget_skipped} AS budget_skipped, ${metric.agreement_checked} AS agreement_checked, ${metric.agreed} AS agreed, ${metric.input_tokens} AS input_tokens, ${metric.output_tokens} AS output_tokens, ${metric.total_tokens} AS total_tokens, ${metric.avg_duration_ms} AS avg_duration_ms, ${metric.p50_duration_ms} AS p50_duration_ms, ${metric.p95_duration_ms} AS p95_duration_ms FROM ai_calls WHERE created_at >= ${sinceParam}`
          .returnsRow(metricRow)
          .build(),
      ),
      db.query(
        db.raw.sql`
      SELECT feature, ${metric.calls} AS calls, ${metric.ok} AS ok, ${metric.invalid_pick} AS invalid_pick, ${metric.rate_limited} AS rate_limited, ${metric.error} AS error, ${metric.budget_skipped} AS budget_skipped, ${metric.agreement_checked} AS agreement_checked, ${metric.agreed} AS agreed, ${metric.input_tokens} AS input_tokens, ${metric.output_tokens} AS output_tokens, ${metric.total_tokens} AS total_tokens, ${metric.avg_duration_ms} AS avg_duration_ms, ${metric.p50_duration_ms} AS p50_duration_ms, ${metric.p95_duration_ms} AS p95_duration_ms FROM ai_calls
      WHERE created_at >= ${sinceParam} GROUP BY feature ORDER BY calls DESC`
          .returnsRow({ feature: "pg/text@1", ...metricRow })
          .build(),
      ),
      db.query(
        db.raw.sql`
      SELECT model, ${metric.calls} AS calls, ${metric.ok} AS ok, ${metric.invalid_pick} AS invalid_pick, ${metric.rate_limited} AS rate_limited, ${metric.error} AS error, ${metric.budget_skipped} AS budget_skipped, ${metric.agreement_checked} AS agreement_checked, ${metric.agreed} AS agreed, ${metric.input_tokens} AS input_tokens, ${metric.output_tokens} AS output_tokens, ${metric.total_tokens} AS total_tokens, ${metric.avg_duration_ms} AS avg_duration_ms, ${metric.p50_duration_ms} AS p50_duration_ms, ${metric.p95_duration_ms} AS p95_duration_ms FROM ai_calls
      WHERE created_at >= ${sinceParam} GROUP BY model ORDER BY calls DESC`
          .returnsRow({ model: "pg/text@1", ...metricRow })
          .build(),
      ),
      db.query(
        db.raw.sql`
      SELECT trigger, ${metric.calls} AS calls, ${metric.ok} AS ok, ${metric.invalid_pick} AS invalid_pick, ${metric.rate_limited} AS rate_limited, ${metric.error} AS error, ${metric.budget_skipped} AS budget_skipped, ${metric.agreement_checked} AS agreement_checked, ${metric.agreed} AS agreed, ${metric.input_tokens} AS input_tokens, ${metric.output_tokens} AS output_tokens, ${metric.total_tokens} AS total_tokens, ${metric.avg_duration_ms} AS avg_duration_ms, ${metric.p50_duration_ms} AS p50_duration_ms, ${metric.p95_duration_ms} AS p95_duration_ms FROM ai_calls
      WHERE created_at >= ${sinceParam} GROUP BY trigger ORDER BY calls DESC`
          .returnsRow({
            trigger: { codecId: "pg/text@1", nullable: true },
            ...metricRow,
          })
          .build(),
      ),
      db.query(
        db.raw.sql`
      SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
        (count(*) FILTER (WHERE status <> 'budget_skipped'))::float8 AS calls,
        (count(*) FILTER (WHERE status IN ('error', 'invalid_pick')))::float8 AS errors,
        (count(*) FILTER (WHERE status = 'rate_limited'))::float8 AS rate_limited,
        (count(*) FILTER (WHERE status = 'budget_skipped'))::float8 AS budget_skipped,
        coalesce(sum(input_tokens), 0)::float8 AS input_tokens,
        coalesce(sum(output_tokens), 0)::float8 AS output_tokens,
        coalesce(sum(total_tokens), 0)::float8 AS total_tokens
      FROM ai_calls WHERE created_at >= ${sinceParam} GROUP BY 1`
          .returnsRow({
            day: "pg/text@1",
            calls: "pg/float8@1",
            errors: "pg/float8@1",
            rate_limited: "pg/float8@1",
            budget_skipped: "pg/float8@1",
            input_tokens: "pg/float8@1",
            output_tokens: "pg/float8@1",
            total_tokens: "pg/float8@1",
          })
          .build(),
      ),
      db.query(
        db.raw.sql`
      SELECT ai_picked,
        count(*)::float8 AS total,
        (count(*) FILTER (WHERE completed_at IS NOT NULL AND NOT failed))::float8 AS completed,
        (count(*) FILTER (WHERE failed))::float8 AS failed,
        (count(*) FILTER (WHERE completed_at IS NULL AND NOT failed))::float8 AS active
      FROM download_history WHERE grabbed_at >= ${sinceParam} GROUP BY ai_picked`
          .returnsRow({
            ai_picked: "pg/bool@1",
            total: "pg/float8@1",
            completed: "pg/float8@1",
            failed: "pg/float8@1",
            active: "pg/float8@1",
          })
          .build(),
      ),
    ]);

  const dailyStats = zeroFilledDays(days, daily, prices, now);

  return {
    days,
    totals: toMetrics(totals[0] ?? EMPTY_ROW, prices),
    by_feature: byFeature.map((r) => ({
      feature: r.feature,
      ...toMetrics(r, prices),
    })),
    by_model: byModel.map((r) => ({ model: r.model, ...toMetrics(r, prices) })),
    by_trigger: byTrigger.map((r) => ({
      trigger: r.trigger,
      ...toMetrics(r, prices),
    })),
    daily: dailyStats,
    grabs: {
      ai: toGrabOutcome(grabs.find((g) => g.ai_picked)),
      classic: toGrabOutcome(grabs.find((g) => !g.ai_picked)),
    },
    prices_configured: prices.input != null || prices.output != null,
    today_spend: dailyStats[dailyStats.length - 1]?.estimated_cost ?? null,
    daily_budget_usd: dailyBudgetUsd,
  };
}

export async function listAiCalls(opts: {
  page: number;
  pageSize: number;
  feature?: string;
  status?: AiCallStatus;
  prices: AiPrices;
}): Promise<AiCallsResponse> {
  const filtered = () =>
    db.orm.public.AiCall.with(
      (q) => opts.feature && q.where({ feature: opts.feature }),
    ).with((q) => opts.status && q.where({ status: opts.status }));

  const [total, rows] = await Promise.all([
    filtered()
      .aggregate((a) => ({ n: a.count() }))
      .then((r) => r.n),
    filtered()
      .orderBy((r) => r.createdAt.desc())
      .orderBy((r) => r.id.desc())
      .offset((opts.page - 1) * opts.pageSize)
      .limit(opts.pageSize)
      .all(),
  ]);

  const mediaIds = [...new Set(rows.flatMap((r) => r.mediaId ?? []))];
  const editionIds = [...new Set(rows.flatMap((r) => r.bookEditionId ?? []))];
  const [media, editions] = await Promise.all([
    mediaIds.length
      ? db.orm.public.LibraryMedia.where((m) => m.id.in(mediaIds))
          .select("id", "title", "type")
          .all()
      : [],
    editionIds.length
      ? db.orm.public.BookEdition.where((b) => b.id.in(editionIds))
          .select("id", "bookId")
          .include("book", (b) => b.select("title"))
          .all()
      : [],
  ]);
  const mediaById = new Map(media.map((m) => [m.id, m]));
  const editionById = new Map(editions.map((e) => [e.id, e]));

  const calls: AiCallEntry[] = rows.map((r) => {
    const m = r.mediaId != null ? mediaById.get(r.mediaId) : undefined;
    const e =
      r.bookEditionId != null ? editionById.get(r.bookEditionId) : undefined;
    return {
      id: r.id,
      feature: r.feature,
      model: r.model,
      structured: r.structured,
      status: r.status as AiCallStatus,
      trigger: r.trigger,
      classic_title: r.classicTitle,
      agreed_with_classic: r.agreedWithClassic,
      error: r.error,
      input_tokens: r.inputTokens,
      output_tokens: r.outputTokens,
      total_tokens: r.totalTokens,
      duration_ms: r.durationMs,
      estimated_cost:
        r.inputTokens == null && r.outputTokens == null
          ? null
          : estimateCost(r.inputTokens ?? 0, r.outputTokens ?? 0, opts.prices),
      media_id: r.mediaId,
      media_title: m?.title ?? null,
      media_type: m?.type ?? null,
      book_id: e?.bookId ?? null,
      book_edition_id: r.bookEditionId,
      book_title: e?.book?.title ?? null,
      picked_title: r.pickedTitle,
      reasoning: r.reasoning,
      created_at: r.createdAt.toISOString(),
    };
  });

  return { calls, total, page: opts.page, page_size: opts.pageSize };
}
