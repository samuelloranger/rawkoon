// Every process holding a provider key reads it from here, scripts included.
import "@rawkoon/api/utils/redactLogs";
import { loadConfig } from "@rawkoon/api/config";
import { createKysely } from "@rawkoon/api/db/createKysely";
import {
  PERF_TIMING_ENABLED,
  recordDbQuery,
} from "@rawkoon/api/services/perf/perfStore";

export const db = createKysely(loadConfig().DATABASE_URL, {
  log: PERF_TIMING_ENABLED
    ? (event) => recordDbQuery(event.queryDurationMillis)
    : undefined,
});
