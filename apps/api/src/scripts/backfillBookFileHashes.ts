import { stat } from "node:fs/promises";
import { db } from "@rawkoon/api/db/kysely";
import { sha256File } from "@rawkoon/api/utils/books/fileHash";

/**
 * Fills `book_files.sha256` for rows imported before the digest was recorded.
 *
 * Without a hash a client can only check a downloaded chapter's byte count, so a
 * file of the right length and wrong content is accepted and then cached
 * indefinitely. Existing libraries have no digests at all, so the client-side
 * check stays inert until this has run.
 *
 * Idempotent and resumable: only rows with a null hash are considered, so it can
 * be interrupted and re-run. Pass --force to re-hash rows that already have one
 * (after restoring files from backup, say).
 *
 * Usage: bun src/scripts/backfillBookFileHashes.ts [--force] [--limit N]
 */
async function main(): Promise<void> {
  const force = process.argv.includes("--force");
  const limitArg = process.argv.indexOf("--limit");
  const limit =
    limitArg !== -1 ? Number(process.argv[limitArg + 1]) : undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
    throw new Error("--limit must be a positive integer");
  }

  let query = db
    .selectFrom("book_files")
    .select(["id", "file_path", "size_bytes"])
    .orderBy("id", "asc");
  if (!force) query = query.where("sha256", "is", null);
  if (limit !== undefined) query = query.limit(limit);
  const files = await query.execute();

  console.log(`[backfill-hashes] ${files.length} file(s) to hash`);

  let hashed = 0;
  let missing = 0;
  let changed = 0;
  let unreadable = 0;

  for (const file of files) {
    // A row whose file is gone, or whose size no longer matches, is a scan
    // problem rather than a hashing one — record it and move on rather than
    // writing a digest that describes something the row does not.
    let onDisk: Awaited<ReturnType<typeof stat>>;
    try {
      onDisk = await stat(file.file_path);
    } catch {
      missing++;
      console.warn(`[backfill-hashes] missing on disk: ${file.file_path}`);
      continue;
    }

    if (file.size_bytes !== null && BigInt(onDisk.size) !== file.size_bytes) {
      changed++;
      console.warn(
        `[backfill-hashes] size mismatch, skipping: ${file.file_path} ` +
          `(db ${file.size_bytes}, disk ${onDisk.size})`,
      );
      continue;
    }

    const sha256 = await sha256File(file.file_path);
    if (sha256 === null) {
      unreadable++;
      console.warn(`[backfill-hashes] unreadable: ${file.file_path}`);
      continue;
    }

    await db
      .updateTable("book_files")
      .set({ sha256 })
      .where("id", "=", file.id)
      .returning("id")
      .executeTakeFirstOrThrow();
    hashed++;
    if (hashed % 25 === 0) {
      console.log(`[backfill-hashes] ${hashed}/${files.length}`);
    }
  }

  console.log(
    `[backfill-hashes] done — hashed ${hashed}, missing ${missing}, ` +
      `size-mismatched ${changed}, unreadable ${unreadable}`,
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.destroy());
