-- Prisma stores list columns as nullable and reads NULL as []. Make the database say what the code assumes:
-- a list column is never NULL and never holds a NULL element. Constraint names are the ones Prisma 8 expects.

UPDATE "authors" SET "monitor_edition_kinds" = COALESCE(array_remove("monitor_edition_kinds", NULL), '{}') WHERE "monitor_edition_kinds" IS NULL OR array_position("monitor_edition_kinds", NULL) IS NOT NULL;
UPDATE "authors" SET "monitor_languages" = COALESCE(array_remove("monitor_languages", NULL), '{}') WHERE "monitor_languages" IS NULL OR array_position("monitor_languages", NULL) IS NOT NULL;
ALTER TABLE "authors"
  ALTER COLUMN "monitor_edition_kinds" SET NOT NULL,
  ADD CONSTRAINT "authors_monitor_edition_kinds_elem_not_null_ac95371e" CHECK (array_position("monitor_edition_kinds", NULL) IS NULL),
  ALTER COLUMN "monitor_languages" SET NOT NULL,
  ADD CONSTRAINT "authors_monitor_languages_elem_not_null_cfa56ef4" CHECK (array_position("monitor_languages", NULL) IS NULL);

UPDATE "book_editions" SET "narrators" = COALESCE(array_remove("narrators", NULL), '{}') WHERE "narrators" IS NULL OR array_position("narrators", NULL) IS NOT NULL;
ALTER TABLE "book_editions"
  ALTER COLUMN "narrators" SET NOT NULL,
  ADD CONSTRAINT "book_editions_narrators_elem_not_null_78d5522a" CHECK (array_position("narrators", NULL) IS NULL);

UPDATE "book_files" SET "language_tags" = COALESCE(array_remove("language_tags", NULL), '{}') WHERE "language_tags" IS NULL OR array_position("language_tags", NULL) IS NOT NULL;
ALTER TABLE "book_files"
  ALTER COLUMN "language_tags" SET NOT NULL,
  ADD CONSTRAINT "book_files_language_tags_elem_not_null_b3d397bb" CHECK (array_position("language_tags", NULL) IS NULL);

UPDATE "book_quality_profiles" SET "allowed_formats" = COALESCE(array_remove("allowed_formats", NULL), '{}') WHERE "allowed_formats" IS NULL OR array_position("allowed_formats", NULL) IS NOT NULL;
UPDATE "book_quality_profiles" SET "preferred_languages" = COALESCE(array_remove("preferred_languages", NULL), '{}') WHERE "preferred_languages" IS NULL OR array_position("preferred_languages", NULL) IS NOT NULL;
UPDATE "book_quality_profiles" SET "prioritized_trackers" = COALESCE(array_remove("prioritized_trackers", NULL), '{}') WHERE "prioritized_trackers" IS NULL OR array_position("prioritized_trackers", NULL) IS NOT NULL;
ALTER TABLE "book_quality_profiles"
  ALTER COLUMN "allowed_formats" SET NOT NULL,
  ADD CONSTRAINT "book_quality_profiles_allowed_formats_elem_not_null_abc3b357" CHECK (array_position("allowed_formats", NULL) IS NULL),
  ALTER COLUMN "preferred_languages" SET NOT NULL,
  ADD CONSTRAINT "book_quality_profiles_preferred_languages_elem_not_nul_df3ed71c" CHECK (array_position("preferred_languages", NULL) IS NULL),
  ALTER COLUMN "prioritized_trackers" SET NOT NULL,
  ADD CONSTRAINT "book_quality_profiles_prioritized_trackers_elem_not_nu_536b1f8a" CHECK (array_position("prioritized_trackers", NULL) IS NULL);

UPDATE "library_books" SET "authors" = COALESCE(array_remove("authors", NULL), '{}') WHERE "authors" IS NULL OR array_position("authors", NULL) IS NOT NULL;
UPDATE "library_books" SET "genres" = COALESCE(array_remove("genres", NULL), '{}') WHERE "genres" IS NULL OR array_position("genres", NULL) IS NOT NULL;
UPDATE "library_books" SET "narrators" = COALESCE(array_remove("narrators", NULL), '{}') WHERE "narrators" IS NULL OR array_position("narrators", NULL) IS NOT NULL;
ALTER TABLE "library_books"
  ALTER COLUMN "authors" SET NOT NULL,
  ADD CONSTRAINT "library_books_authors_elem_not_null_2033f92a" CHECK (array_position("authors", NULL) IS NULL),
  ALTER COLUMN "genres" SET NOT NULL,
  ADD CONSTRAINT "library_books_genres_elem_not_null_6dc02271" CHECK (array_position("genres", NULL) IS NULL),
  ALTER COLUMN "narrators" SET NOT NULL,
  ADD CONSTRAINT "library_books_narrators_elem_not_null_78d5522a" CHECK (array_position("narrators", NULL) IS NULL);

UPDATE "library_health_log" SET "warnings" = COALESCE(array_remove("warnings", NULL), '{}') WHERE "warnings" IS NULL OR array_position("warnings", NULL) IS NOT NULL;
ALTER TABLE "library_health_log"
  ALTER COLUMN "warnings" SET NOT NULL,
  ADD CONSTRAINT "library_health_log_warnings_elem_not_null_43512328" CHECK (array_position("warnings", NULL) IS NULL);

UPDATE "library_media" SET "company_ids" = COALESCE(array_remove("company_ids", NULL), '{}') WHERE "company_ids" IS NULL OR array_position("company_ids", NULL) IS NOT NULL;
UPDATE "library_media" SET "genre_ids" = COALESCE(array_remove("genre_ids", NULL), '{}') WHERE "genre_ids" IS NULL OR array_position("genre_ids", NULL) IS NOT NULL;
UPDATE "library_media" SET "keyword_ids" = COALESCE(array_remove("keyword_ids", NULL), '{}') WHERE "keyword_ids" IS NULL OR array_position("keyword_ids", NULL) IS NOT NULL;
UPDATE "library_media" SET "network_ids" = COALESCE(array_remove("network_ids", NULL), '{}') WHERE "network_ids" IS NULL OR array_position("network_ids", NULL) IS NOT NULL;
ALTER TABLE "library_media"
  ALTER COLUMN "company_ids" SET NOT NULL,
  ADD CONSTRAINT "library_media_company_ids_elem_not_null_0bc2cc57" CHECK (array_position("company_ids", NULL) IS NULL),
  ALTER COLUMN "genre_ids" SET NOT NULL,
  ADD CONSTRAINT "library_media_genre_ids_elem_not_null_8172e46e" CHECK (array_position("genre_ids", NULL) IS NULL),
  ALTER COLUMN "keyword_ids" SET NOT NULL,
  ADD CONSTRAINT "library_media_keyword_ids_elem_not_null_b916b6f4" CHECK (array_position("keyword_ids", NULL) IS NULL),
  ALTER COLUMN "network_ids" SET NOT NULL,
  ADD CONSTRAINT "library_media_network_ids_elem_not_null_f222109a" CHECK (array_position("network_ids", NULL) IS NULL);

UPDATE "media_files" SET "language_tags" = COALESCE(array_remove("language_tags", NULL), '{}') WHERE "language_tags" IS NULL OR array_position("language_tags", NULL) IS NOT NULL;
ALTER TABLE "media_files"
  ALTER COLUMN "language_tags" SET NOT NULL,
  ADD CONSTRAINT "media_files_language_tags_elem_not_null_b3d397bb" CHECK (array_position("language_tags", NULL) IS NULL);

UPDATE "media_requests" SET "seasons" = COALESCE(array_remove("seasons", NULL), '{}') WHERE "seasons" IS NULL OR array_position("seasons", NULL) IS NOT NULL;
ALTER TABLE "media_requests"
  ALTER COLUMN "seasons" SET NOT NULL,
  ADD CONSTRAINT "media_requests_seasons_elem_not_null_97ba3a86" CHECK (array_position("seasons", NULL) IS NULL);

UPDATE "media_settings" SET "blocked_extensions" = COALESCE(array_remove("blocked_extensions", NULL), '{}') WHERE "blocked_extensions" IS NULL OR array_position("blocked_extensions", NULL) IS NOT NULL;
UPDATE "media_settings" SET "book_metadata_source_order" = COALESCE(array_remove("book_metadata_source_order", NULL), '{}') WHERE "book_metadata_source_order" IS NULL OR array_position("book_metadata_source_order", NULL) IS NOT NULL;
ALTER TABLE "media_settings"
  ALTER COLUMN "blocked_extensions" SET NOT NULL,
  ADD CONSTRAINT "media_settings_blocked_extensions_elem_not_null_2b0566d7" CHECK (array_position("blocked_extensions", NULL) IS NULL),
  ALTER COLUMN "book_metadata_source_order" SET NOT NULL,
  ADD CONSTRAINT "media_settings_book_metadata_source_order_elem_not_nul_0fc60f2e" CHECK (array_position("book_metadata_source_order", NULL) IS NULL);

UPDATE "quality_profiles" SET "preferred_codecs" = COALESCE(array_remove("preferred_codecs", NULL), '{}') WHERE "preferred_codecs" IS NULL OR array_position("preferred_codecs", NULL) IS NOT NULL;
UPDATE "quality_profiles" SET "preferred_languages" = COALESCE(array_remove("preferred_languages", NULL), '{}') WHERE "preferred_languages" IS NULL OR array_position("preferred_languages", NULL) IS NOT NULL;
UPDATE "quality_profiles" SET "preferred_sources" = COALESCE(array_remove("preferred_sources", NULL), '{}') WHERE "preferred_sources" IS NULL OR array_position("preferred_sources", NULL) IS NOT NULL;
UPDATE "quality_profiles" SET "prioritized_trackers" = COALESCE(array_remove("prioritized_trackers", NULL), '{}') WHERE "prioritized_trackers" IS NULL OR array_position("prioritized_trackers", NULL) IS NOT NULL;
ALTER TABLE "quality_profiles"
  ALTER COLUMN "preferred_codecs" SET DEFAULT ARRAY[]::TEXT[],
  ALTER COLUMN "preferred_codecs" SET NOT NULL,
  ADD CONSTRAINT "quality_profiles_preferred_codecs_elem_not_null_2f78a63a" CHECK (array_position("preferred_codecs", NULL) IS NULL),
  ALTER COLUMN "preferred_languages" SET NOT NULL,
  ADD CONSTRAINT "quality_profiles_preferred_languages_elem_not_null_df3ed71c" CHECK (array_position("preferred_languages", NULL) IS NULL),
  ALTER COLUMN "preferred_sources" SET DEFAULT ARRAY[]::TEXT[],
  ALTER COLUMN "preferred_sources" SET NOT NULL,
  ADD CONSTRAINT "quality_profiles_preferred_sources_elem_not_null_98d8ab2f" CHECK (array_position("preferred_sources", NULL) IS NULL),
  ALTER COLUMN "prioritized_trackers" SET NOT NULL,
  ADD CONSTRAINT "quality_profiles_prioritized_trackers_elem_not_null_536b1f8a" CHECK (array_position("prioritized_trackers", NULL) IS NULL);
