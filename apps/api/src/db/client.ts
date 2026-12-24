import type { SqlMiddleware } from "@prisma/orm-postgres/family-runtime";
import postgres from "@prisma/orm-postgres/runtime";
import { contractFromJson } from "@prisma/orm-postgres/static";
import { loadConfig } from "@rawkoon/api/config";
import {
  PERF_TIMING_ENABLED,
  recordDbQuery,
} from "@rawkoon/api/services/perf/perfStore";
import type { Contract } from "./contract/contract.d.ts";
import contractJson from "./contract/contract.json" with { type: "json" };

// Optional only under NODE_ENV=test, where an unmocked query then rejects.
const { DATABASE_URL } = loadConfig();

/** Feeds the perf baseline; registered only when PERF_TIMING_ENABLED=true. */
const queryTimer: SqlMiddleware = {
  name: "perf-query-timer",
  familyId: "sql",
  async activityEnded(_activity, result) {
    if (result.kind === "statement") recordDbQuery(result.latencyMs);
  },
};

export const db = postgres({
  contract: contractFromJson<Contract>(contractJson),
  ...(DATABASE_URL ? { url: DATABASE_URL } : {}),
  ...(PERF_TIMING_ENABLED ? { middleware: [queryTimer] } : {}),
});
