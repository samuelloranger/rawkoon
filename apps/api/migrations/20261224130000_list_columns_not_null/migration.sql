-- Prisma read a NULL list as []. Make the columns say what the code assumes.

UPDATE "authors" SET "monitor_edition_kinds" = '{}' WHERE "monitor_edition_kinds" IS NULL;
ALTER TABLE "authors"
  ALTER COLUMN "monitor_edition_kinds" SET NOT NULL;

UPDATE "book_editions" SET "narrators" = '{}' WHERE "narrators" IS NULL;
ALTER TABLE "book_editions"
  ALTER COLUMN "narrators" SET NOT NULL;

UPDATE "book_files" SET "language_tags" = '{}' WHERE "language_tags" IS NULL;
ALTER TABLE "book_files"
  ALTER COLUMN "language_tags" SET NOT NULL;

UPDATE "book_quality_profiles" SET "allowed_formats" = '{}' WHERE "allowed_formats" IS NULL;
UPDATE "book_quality_profiles" SET "preferred_languages" = '{}' WHERE "preferred_languages" IS NULL;
UPDATE "book_quality_profiles" SET "prioritized_trackers" = '{}' WHERE "prioritized_trackers" IS NULL;
ALTER TABLE "book_quality_profiles"
  ALTER COLUMN "allowed_formats" SET NOT NULL,
  ALTER COLUMN "preferred_languages" SET NOT NULL,
  ALTER COLUMN "prioritized_trackers" SET NOT NULL;

UPDATE "library_books" SET "authors" = '{}' WHERE "authors" IS NULL;
UPDATE "library_books" SET "genres" = '{}' WHERE "genres" IS NULL;
UPDATE "library_books" SET "narrators" = '{}' WHERE "narrators" IS NULL;
ALTER TABLE "library_books"
  ALTER COLUMN "authors" SET NOT NULL,
  ALTER COLUMN "genres" SET NOT NULL,
  ALTER COLUMN "narrators" SET NOT NULL;

UPDATE "library_health_log" SET "warnings" = '{}' WHERE "warnings" IS NULL;
ALTER TABLE "library_health_log"
  ALTER COLUMN "warnings" SET NOT NULL;

UPDATE "media_files" SET "language_tags" = '{}' WHERE "language_tags" IS NULL;
ALTER TABLE "media_files"
  ALTER COLUMN "language_tags" SET NOT NULL;

UPDATE "media_settings" SET "blocked_extensions" = '{}' WHERE "blocked_extensions" IS NULL;
UPDATE "media_settings" SET "book_metadata_source_order" = '{}' WHERE "book_metadata_source_order" IS NULL;
ALTER TABLE "media_settings"
  ALTER COLUMN "blocked_extensions" SET NOT NULL,
  ALTER COLUMN "book_metadata_source_order" SET NOT NULL;

UPDATE "quality_profiles" SET "preferred_codecs" = '{}' WHERE "preferred_codecs" IS NULL;
UPDATE "quality_profiles" SET "preferred_languages" = '{}' WHERE "preferred_languages" IS NULL;
UPDATE "quality_profiles" SET "preferred_sources" = '{}' WHERE "preferred_sources" IS NULL;
UPDATE "quality_profiles" SET "prioritized_trackers" = '{}' WHERE "prioritized_trackers" IS NULL;
ALTER TABLE "quality_profiles"
  ALTER COLUMN "preferred_codecs" SET DEFAULT ARRAY[]::TEXT[],
  ALTER COLUMN "preferred_codecs" SET NOT NULL,
  ALTER COLUMN "preferred_languages" SET NOT NULL,
  ALTER COLUMN "preferred_sources" SET DEFAULT ARRAY[]::TEXT[],
  ALTER COLUMN "preferred_sources" SET NOT NULL,
  ALTER COLUMN "prioritized_trackers" SET NOT NULL;
