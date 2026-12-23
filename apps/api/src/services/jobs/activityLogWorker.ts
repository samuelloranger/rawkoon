import type { Job } from "bullmq";
import { db } from "@rawkoon/api/db/client";
import type { Json } from "@rawkoon/api/db/types";

export interface ActivityLogJobData {
  type: string;
  userId?: string | null;
  payload?: Json;
  createdAt?: string; // ISO string for serialization
}

export async function processActivityLogJob(job: Job<ActivityLogJobData>) {
  const { type, userId, payload, createdAt } = job.data;

  try {
    await db.orm.public.ActivityLog.create({
      type,
      userId: userId ?? null,
      payload: payload ?? null,
      createdAt: createdAt ? new Date(createdAt) : new Date(),
    });
    return { success: true };
  } catch (error) {
    console.warn(
      `[ActivityLogWorker] Failed to write activity log: ${type}`,
      error,
    );
    throw error;
  }
}
