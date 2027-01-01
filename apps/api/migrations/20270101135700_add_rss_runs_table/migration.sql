-- Add a persistent record of each completed RSS poll run.
CREATE TABLE "rss_runs" (
    "id" SERIAL NOT NULL,
    "status" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL,
    "completed_at" TIMESTAMP(3) NOT NULL,
    "error" TEXT,
    "releases_found" INTEGER NOT NULL,
    "releases_grabbed" INTEGER NOT NULL,
    "releases_grabbed_by_ai" INTEGER NOT NULL,
    "indexers" JSONB NOT NULL DEFAULT '[]',
    CONSTRAINT "rss_runs_pkey" PRIMARY KEY ("id")
);
