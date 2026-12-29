import { useState, useEffect } from "react";
import { LIBRARY_ENDPOINTS } from "@/lib/endpoints";
import { subscribeEventStream } from "@/lib/sharedEventStream";
import type { MigrateJobStatus } from "@rawkoon/shared/types";

const MIGRATE_STATUS_DEFAULT: MigrateJobStatus = {
  job_id: null,
  state: "unknown",
  progress: null,
  result: null,
  error: null,
  started_at: null,
  finished_at: null,
};

export function useMigrateStatus() {
  const [status, setStatus] = useState<MigrateJobStatus>(
    MIGRATE_STATUS_DEFAULT,
  );

  useEffect(
    () =>
      subscribeEventStream(LIBRARY_ENDPOINTS.MIGRATE_STATUS, {
        onMessage: (data) => {
          try {
            setStatus(JSON.parse(data) as MigrateJobStatus);
          } catch {
            // ignore parse errors
          }
        },
      }),
    [],
  );

  return status;
}
