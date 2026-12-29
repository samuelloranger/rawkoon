-- Serialize rollup refreshes per parent row and repair counts they already got wrong.
--
-- The rollup triggers recompute a parent's summary columns from its children
-- after each row change. Two concurrent statements touching the same parent
-- each ran their aggregate before the other committed, then the last UPDATE
-- won with a count that missed the other's rows. Every refresh function now
-- locks the parent row first; the next statement's READ COMMITTED snapshot
-- sees everything committed while it waited for the lock.
--
-- Lock with FOR NO KEY UPDATE, not FOR UPDATE: the child INSERT's foreign-key
-- check already holds FOR KEY SHARE on the parent row, so FOR UPDATE would
-- conflict with it and deadlock parallel inserts of the same parent.
--
-- Repairs every rollup the race could have left low: library_media episode
-- counts / total_size_bytes / last_grabbed_at, book_editions totals /
-- last_grabbed_at, and library_books.authors.

-- ---------------------------------------------------------------------------
-- 1. Lock the parent row before aggregating
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION refresh_library_media_episode_counts(p_media_id INT) RETURNS void AS $$
BEGIN
  IF p_media_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM 1 FROM "library_media" WHERE "id" = p_media_id FOR NO KEY UPDATE;
  UPDATE "library_media" lm
  SET
    "episode_count" = NULLIF(agg.total, 0),
    "downloaded_episode_count" = CASE WHEN agg.total = 0 THEN NULL ELSE agg.downloaded END,
    "season_count" = NULLIF(agg.seasons, 0)
  FROM (
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE le."status" = 'downloaded')::int AS downloaded,
      COUNT(DISTINCT le."season")::int AS seasons
    FROM "library_episodes" le
    WHERE le."media_id" = p_media_id
  ) agg
  WHERE lm."id" = p_media_id;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION refresh_library_media_total_size(p_media_id INT) RETURNS void AS $$
BEGIN
  IF p_media_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM 1 FROM "library_media" WHERE "id" = p_media_id FOR NO KEY UPDATE;
  UPDATE "library_media" lm
  SET "total_size_bytes" = NULLIF(
    COALESCE((
      -- Disjoint by construction (media_id IS NULL vs NOT NULL), so a file is
      -- summed once even when it carries both media_id and episode_id.
      SELECT SUM(t."size_bytes") FROM (
        SELECT mf."size_bytes"
        FROM "media_files" mf
        WHERE mf."media_id" = p_media_id
        UNION ALL
        SELECT mf."size_bytes"
        FROM "media_files" mf
        JOIN "library_episodes" le ON le."id" = mf."episode_id"
        WHERE mf."media_id" IS NULL AND le."media_id" = p_media_id
      ) t
    ), 0),
    0
  )
  WHERE lm."id" = p_media_id;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION refresh_library_media_last_grabbed(p_media_id INT) RETURNS void AS $$
BEGIN
  IF p_media_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM 1 FROM "library_media" WHERE "id" = p_media_id FOR NO KEY UPDATE;
  UPDATE "library_media" lm
  SET "last_grabbed_at" = (
    SELECT MAX(dh."grabbed_at")
    FROM "download_history" dh
    WHERE dh."media_id" = p_media_id
  )
  WHERE lm."id" = p_media_id;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION refresh_library_book_authors(p_book_id INT) RETURNS void AS $$
BEGIN
  IF p_book_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM 1 FROM "library_books" WHERE "id" = p_book_id FOR NO KEY UPDATE;
  UPDATE "library_books" lb
  SET "authors" = COALESCE((
    SELECT array_agg(a."google_author_name" ORDER BY a."google_author_name")
    FROM "book_authors" ba
    JOIN "authors" a ON a."id" = ba."author_id"
    WHERE ba."book_id" = p_book_id AND ba."role" = 'author'
  ), ARRAY[]::text[])
  WHERE lb."id" = p_book_id;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION refresh_book_edition_totals(p_edition_id INT) RETURNS void AS $$
BEGIN
  IF p_edition_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM 1 FROM "book_editions" WHERE "id" = p_edition_id FOR NO KEY UPDATE;
  UPDATE "book_editions" be
  SET
    "total_size_bytes" = NULLIF(COALESCE((
      SELECT SUM(bf."size_bytes") FROM "book_files" bf
      WHERE bf."edition_id" = p_edition_id
    ), 0), 0),
    "duration_secs" = (
      SELECT NULLIF(ROUND(COALESCE(SUM(bf."duration_secs"), 0))::int, 0)
      FROM "book_files" bf
      WHERE bf."edition_id" = p_edition_id
    )
  WHERE be."id" = p_edition_id;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION refresh_book_edition_last_grabbed(p_edition_id INT) RETURNS void AS $$
BEGIN
  IF p_edition_id IS NULL THEN
    RETURN;
  END IF;
  PERFORM 1 FROM "book_editions" WHERE "id" = p_edition_id FOR NO KEY UPDATE;
  UPDATE "book_editions" be
  SET "last_grabbed_at" = (
    SELECT MAX(dh."grabbed_at") FROM "download_history" dh
    WHERE dh."book_edition_id" = p_edition_id
  )
  WHERE be."id" = p_edition_id;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- 2. Repair stored rollups in one set-based pass each
-- ---------------------------------------------------------------------------

WITH counts AS (
  SELECT
    le."media_id" AS media_id,
    COUNT(*)::int AS total,
    COUNT(*) FILTER (WHERE le."status" = 'downloaded')::int AS downloaded,
    COUNT(DISTINCT le."season")::int AS seasons
  FROM "library_episodes" le
  GROUP BY le."media_id"
)
UPDATE "library_media" lm
SET
  "episode_count" = NULLIF(agg.total, 0),
  "downloaded_episode_count" = CASE WHEN agg.total = 0 THEN NULL ELSE agg.downloaded END,
  "season_count" = NULLIF(agg.seasons, 0)
FROM (
  SELECT
    m."id" AS media_id,
    COALESCE(c.total, 0) AS total,
    COALESCE(c.downloaded, 0) AS downloaded,
    COALESCE(c.seasons, 0) AS seasons
  FROM "library_media" m
  LEFT JOIN counts c ON c.media_id = m."id"
) agg
WHERE agg.media_id = lm."id";

WITH sums AS (
  SELECT
    COALESCE(mf."media_id", le."media_id") AS media_id,
    SUM(mf."size_bytes") AS total
  FROM "media_files" mf
  LEFT JOIN "library_episodes" le ON le."id" = mf."episode_id"
  WHERE COALESCE(mf."media_id", le."media_id") IS NOT NULL
  GROUP BY 1
)
UPDATE "library_media" lm
SET "total_size_bytes" = NULLIF(COALESCE(agg.total, 0), 0)
FROM (
  SELECT m."id" AS media_id, s.total
  FROM "library_media" m
  LEFT JOIN sums s ON s.media_id = m."id"
) agg
WHERE agg.media_id = lm."id";

WITH grabs AS (
  SELECT dh."media_id" AS media_id, MAX(dh."grabbed_at") AS grabbed_at
  FROM "download_history" dh
  WHERE dh."media_id" IS NOT NULL
  GROUP BY dh."media_id"
)
UPDATE "library_media" lm
SET "last_grabbed_at" = agg.grabbed_at
FROM (
  SELECT m."id" AS media_id, g.grabbed_at
  FROM "library_media" m
  LEFT JOIN grabs g ON g.media_id = m."id"
) agg
WHERE agg.media_id = lm."id";

WITH totals AS (
  SELECT
    bf."edition_id" AS edition_id,
    SUM(bf."size_bytes") AS size_bytes,
    SUM(bf."duration_secs") AS duration_secs
  FROM "book_files" bf
  GROUP BY bf."edition_id"
)
UPDATE "book_editions" be
SET
  "total_size_bytes" = NULLIF(COALESCE(agg.size_bytes, 0), 0),
  "duration_secs" = NULLIF(ROUND(COALESCE(agg.duration_secs, 0))::int, 0)
FROM (
  SELECT e."id" AS edition_id, t.size_bytes, t.duration_secs
  FROM "book_editions" e
  LEFT JOIN totals t ON t.edition_id = e."id"
) agg
WHERE agg.edition_id = be."id";

WITH grabs AS (
  SELECT dh."book_edition_id" AS edition_id, MAX(dh."grabbed_at") AS grabbed_at
  FROM "download_history" dh
  WHERE dh."book_edition_id" IS NOT NULL
  GROUP BY dh."book_edition_id"
)
UPDATE "book_editions" be
SET "last_grabbed_at" = agg.grabbed_at
FROM (
  SELECT e."id" AS edition_id, g.grabbed_at
  FROM "book_editions" e
  LEFT JOIN grabs g ON g.edition_id = e."id"
) agg
WHERE agg.edition_id = be."id";

WITH author_lists AS (
  SELECT ba."book_id" AS book_id,
         array_agg(a."google_author_name" ORDER BY a."google_author_name") AS authors
  FROM "book_authors" ba
  JOIN "authors" a ON a."id" = ba."author_id"
  WHERE ba."role" = 'author'
  GROUP BY ba."book_id"
)
UPDATE "library_books" lb
SET "authors" = COALESCE(agg.authors, ARRAY[]::text[])
FROM (
  SELECT b."id" AS book_id, al.authors
  FROM "library_books" b
  LEFT JOIN author_lists al ON al.book_id = b."id"
) agg
WHERE agg.book_id = lb."id";
