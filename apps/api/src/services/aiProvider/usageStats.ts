import { sql } from "kysely";
import { db } from "@rawkoon/api/db/kysely";
import type {
  AiCallEntry,
  AiCallsResponse,
  AiCallStatus,
  AiDailyStats,
  AiGrabOutcome,
  AiStatsResponse,
  AiUsageMetrics,
} from "@rawkoon/shared/types";
import { DAY_MS } from "@rawkoon/shared/units";

export type AiPrices = { input?: number; output?: number };

type MetricsRow = {
  calls: number;
  ok: number;
  invalidPick: number;
  rateLimited: number;
  error: number;
  budgetSkipped: number;
  agreementChecked: number;
  agreed: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgDurationMs: number | null;
  p50DurationMs: number | null;
  p95DurationMs: number | null;
};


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
    invalid_pick: row.invalidPick,
    rate_limited: row.rateLimited,
    error: row.error,
    budget_skipped: row.budgetSkipped,
    agreement_checked: row.agreementChecked,
    agreement_rate:
      row.agreementChecked > 0 ? row.agreed / row.agreementChecked : null,
    success_rate: row.calls > 0 ? row.ok / row.calls : 0,
    input_tokens: row.inputTokens,
    output_tokens: row.outputTokens,
    total_tokens: row.totalTokens,
    avg_duration_ms: row.avgDurationMs,
    p50_duration_ms: row.p50DurationMs,
    p95_duration_ms: row.p95DurationMs,
    estimated_cost: estimateCost(row.inputTokens, row.outputTokens, prices),
  };
}

const EMPTY_ROW: MetricsRow = {
  calls: 0,
  ok: 0,
  invalidPick: 0,
  rateLimited: 0,
  error: 0,
  budgetSkipped: 0,
  agreementChecked: 0,
  agreed: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  avgDurationMs: null,
  p50DurationMs: null,
  p95DurationMs: null,
};

// float8 casts keep Postgres bigint/numeric out of JSON as BigInt or strings.
export const METRIC_COLUMNS = sql`
  (count(*) FILTER (WHERE status <> 'budget_skipped'))::float8 AS calls,
  (count(*) FILTER (WHERE status = 'ok'))::float8 AS ok,
  (count(*) FILTER (WHERE status = 'invalid_pick'))::float8 AS invalid_pick,
  (count(*) FILTER (WHERE status = 'rate_limited'))::float8 AS rate_limited,
  (count(*) FILTER (WHERE status = 'error'))::float8 AS error,
  (count(*) FILTER (WHERE status = 'budget_skipped'))::float8 AS budget_skipped,
  (count(*) FILTER (WHERE agreed_with_classic IS NOT NULL))::float8 AS agreement_checked,
  (count(*) FILTER (WHERE agreed_with_classic))::float8 AS agreed,
  coalesce(sum(input_tokens), 0)::float8 AS input_tokens,
  coalesce(sum(output_tokens), 0)::float8 AS output_tokens,
  coalesce(sum(total_tokens), 0)::float8 AS total_tokens,
  (avg(duration_ms) FILTER (WHERE status <> 'budget_skipped'))::float8 AS avg_duration_ms,
  (percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE status <> 'budget_skipped'))::float8 AS p50_duration_ms,
  (percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE status <> 'budget_skipped'))::float8 AS p95_duration_ms`;

function zeroFilledDays(
  days: number,
  rows: Array<{
    day: string;
    calls: number;
    errors: number;
    rateLimited: number;
    budgetSkipped: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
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
      rate_limited: row?.rateLimited ?? 0,
      budget_skipped: row?.budgetSkipped ?? 0,
      total_tokens: row?.totalTokens ?? 0,
      estimated_cost: estimateCost(
        row?.inputTokens ?? 0,
        row?.outputTokens ?? 0,
        prices,
      ),
    });
  }
  return out;
}

type GrabRow = {
  aiPicked: boolean;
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

  const [totals, byFeature, byModel, byTrigger, daily, grabs] =
    await Promise.all([
      sql<MetricsRow>`
      SELECT ${METRIC_COLUMNS} FROM ai_calls WHERE created_at >= ${since}`
        .execute(db)
        .then((r) => r.rows),
      sql<MetricsRow & { feature: string }>`
      SELECT feature, ${METRIC_COLUMNS} FROM ai_calls
      WHERE created_at >= ${since} GROUP BY feature ORDER BY calls DESC`
        .execute(db)
        .then((r) => r.rows),
      sql<MetricsRow & { model: string }>`
      SELECT model, ${METRIC_COLUMNS} FROM ai_calls
      WHERE created_at >= ${since} GROUP BY model ORDER BY calls DESC`
        .execute(db)
        .then((r) => r.rows),
      sql<MetricsRow & { trigger: string | null }>`
      SELECT trigger, ${METRIC_COLUMNS} FROM ai_calls
      WHERE created_at >= ${since} GROUP BY trigger ORDER BY calls DESC`
        .execute(db)
        .then((r) => r.rows),
      sql<{
        day: string;
        calls: number;
        errors: number;
        rateLimited: number;
        budgetSkipped: number;
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
      }>`
      SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
        (count(*) FILTER (WHERE status <> 'budget_skipped'))::float8 AS calls,
        (count(*) FILTER (WHERE status IN ('error', 'invalid_pick')))::float8 AS errors,
        (count(*) FILTER (WHERE status = 'rate_limited'))::float8 AS rate_limited,
        (count(*) FILTER (WHERE status = 'budget_skipped'))::float8 AS budget_skipped,
        coalesce(sum(input_tokens), 0)::float8 AS input_tokens,
        coalesce(sum(output_tokens), 0)::float8 AS output_tokens,
        coalesce(sum(total_tokens), 0)::float8 AS total_tokens
      FROM ai_calls WHERE created_at >= ${since} GROUP BY 1`
        .execute(db)
        .then((r) => r.rows),
      sql<GrabRow>`
      SELECT ai_picked,
        count(*)::float8 AS total,
        (count(*) FILTER (WHERE completed_at IS NOT NULL AND NOT failed))::float8 AS completed,
        (count(*) FILTER (WHERE failed))::float8 AS failed,
        (count(*) FILTER (WHERE completed_at IS NULL AND NOT failed))::float8 AS active
      FROM download_history WHERE grabbed_at >= ${since} GROUP BY ai_picked`
        .execute(db)
        .then((r) => r.rows),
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
      ai: toGrabOutcome(grabs.find((g) => g.aiPicked)),
      classic: toGrabOutcome(grabs.find((g) => !g.aiPicked)),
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
  const { feature, status } = opts;

  const [countRow, rows] = await Promise.all([
    db
      .selectFrom("aiCalls")
      .select((eb) => eb.fn.countAll().as("n"))
      .$if(Boolean(feature), (q) => q.where("feature", "=", feature!))
      .$if(Boolean(status), (q) => q.where("status", "=", status!))
      .executeTakeFirstOrThrow(),
    db
      .selectFrom("aiCalls")
      .selectAll()
      .$if(Boolean(feature), (q) => q.where("feature", "=", feature!))
      .$if(Boolean(status), (q) => q.where("status", "=", status!))
      .orderBy("createdAt", "desc")
      .orderBy("id", "desc")
      .offset((opts.page - 1) * opts.pageSize)
      .limit(opts.pageSize)
      .execute(),
  ]);
  const total = Number(countRow.n);

  const mediaIds = [...new Set(rows.flatMap((r) => r.mediaId ?? []))];
  const editionIds = [...new Set(rows.flatMap((r) => r.bookEditionId ?? []))];
  const [media, editions] = await Promise.all([
    mediaIds.length
      ? db
          .selectFrom("libraryMedia")
          .select(["id", "title", "type"])
          .where("id", "in", mediaIds)
          .execute()
      : [],
    editionIds.length
      ? db
          .selectFrom("bookEditions")
          .innerJoin("libraryBooks", "libraryBooks.id", "bookEditions.bookId")
          .select([
            "bookEditions.id",
            "bookEditions.bookId",
            "libraryBooks.title as bookTitle",
          ])
          .where("bookEditions.id", "in", editionIds)
          .execute()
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
      book_title: e?.bookTitle ?? null,
      picked_title: r.pickedTitle,
      reasoning: r.reasoning,
      created_at: r.createdAt.toISOString(),
    };
  });

  return { calls, total, page: opts.page, page_size: opts.pageSize };
}
