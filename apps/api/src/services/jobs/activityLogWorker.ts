import type { Job } from "bullmq";
import { db } from "@rawkoon/api/db/kysely";
import { jsonb } from "@rawkoon/api/db/rows";
import type { Json } from "@rawkoon/api/db/types";
import type { Prisma } from "@prisma/client";

export interface ActivityLogJobData {
  type: string;
  userId?: string | null;
  payload?: Prisma.InputJsonValue;
  createdAt?: string; // ISO string for serialization
}

export async function processActivityLogJob(job: Job<ActivityLogJobData>) {
  const { type, userId, payload, createdAt } = job.data;

  try {
    await db
      .insertInto("activity_logs")
      .values({
        type,
        user_id: userId ?? null,
        // A missing payload is SQL NULL, not the JSON null that jsonb() would write.
        payload: payload == null ? null : jsonb(payload as Json),
        created_at: createdAt ? new Date(createdAt) : new Date(),
      })
      .execute();
    return { success: true };
  } catch (error) {
    console.warn(
      `[ActivityLogWorker] Failed to write activity log: ${type}`,
      error,
    );
    throw error;
  }
}
