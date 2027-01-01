export const QUEUE_NAMES = {
  EXPRESS: "express",
  SCHEDULED_TASKS: "scheduled-tasks",
  LIBRARY_MIGRATE: "library-migrate",
  LIBRARY_REINDEX_LANGUAGES: "library-reindex-languages",
  LIBRARY_REMUX: "library-remux",
  LIBRARY_POST_PROCESS: "library-post-process",
  BOOK_POSITION_SYNC: "book-position-sync",
  CLIPS: "clips",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];
