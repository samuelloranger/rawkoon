import { randomBytes } from "node:crypto";
import { isUniqueViolation } from "@rawkoon/api/db/errors";
import { db } from "@rawkoon/api/db/kysely";
import { touch } from "@rawkoon/api/db/touch";
import { createCredentialUser } from "@rawkoon/api/services/account/credentialUser";
import { addOrUpdateLibraryFromTmdb } from "@rawkoon/api/services/libraryFromTmdb";
import { upsertWatchlistItem } from "@rawkoon/api/services/medias/watchlist";
import { hashPassword } from "@rawkoon/api/utils/password";
import { getGlobalTmdbRegion } from "@rawkoon/api/utils/medias/tmdbRegion";
import type { SeerrImportResult } from "@rawkoon/shared/types";
import type { SeerrIntegrationConfig } from "@rawkoon/api/utils/integrations/types";
import {
  createMetadataResolver,
  higherStatus,
  loadPlan,
  parseDate,
  type LibraryRow,
  type RequestRow,
  type RequestStatus,
} from "@rawkoon/api/services/seerr/seerrPlan";

/** Existing picks are unioned with the incoming seasons; an all-seasons request is never narrowed. */
function preservedSeasons(
  existing: RequestRow | null,
  incoming: number[],
): { seasons: number[]; seasonMode: string | null } {
  if (!existing) {
    return incoming.length > 0
      ? { seasons: incoming, seasonMode: "pick" }
      : { seasons: [], seasonMode: null };
  }
  const existingSeasons = existing.seasons ?? [];
  const existingPicks =
    existing.seasonMode === "pick" || existingSeasons.length > 0;
  if (!existingPicks) {
    return { seasons: existingSeasons, seasonMode: existing.seasonMode };
  }
  const union = [...new Set([...existingSeasons, ...incoming])].sort(
    (a, b) => a - b,
  );
  return union.length > 0
    ? { seasons: union, seasonMode: "pick" }
    : { seasons: existingSeasons, seasonMode: existing.seasonMode };
}

async function defaultProfileFor(
  type: "movie" | "show",
): Promise<number | null> {
  const settings = await db
    .selectFrom("mediaSettings")
    .select(["defaultMovieQualityProfileId", "defaultShowQualityProfileId"])
    .where("id", "=", 1)
    .executeTakeFirst();
  const configured =
    type === "movie"
      ? settings?.defaultMovieQualityProfileId
      : settings?.defaultShowQualityProfileId;
  if (configured != null) return configured;
  const fallback = await db
    .selectFrom("qualityProfiles")
    .select("id")
    .orderBy("id")
    .limit(1)
    .executeTakeFirst();
  return fallback?.id ?? null;
}

export async function applySeerrImport(
  config: SeerrIntegrationConfig,
): Promise<SeerrImportResult> {
  const plan = await loadPlan(config);
  const result: SeerrImportResult = {
    users: { created: 0, linked: 0, skipped: 0, errors: [] },
    requests: {
      created: 0,
      updated: 0,
      monitored_added: 0,
      skipped: 0,
      skipped_4k: plan.skipped4k,
      skipped_blocklisted: plan.skippedBlocklisted,
      warnings: plan.requestWarnings,
      errors: [],
    },
    watchlists: {
      supported: plan.watchlistsSupported,
      imported: 0,
      updated: 0,
      skipped: 0,
      warnings: plan.watchlistsSupported ? plan.watchlistWarnings : [],
      errors: [],
    },
  };

  const rawkoonUserBySeerrId = new Map<number, string>();

  for (const user of plan.users) {
    if (user.action === "conflict") {
      result.users.skipped++;
      result.users.errors.push(
        `${user.accountEmail}: email matches a Rawkoon account linked to another Seerr user; user and imported data skipped`,
      );
      continue;
    }
    if (user.action === "linked") {
      if (user.rawkoonUserId) {
        rawkoonUserBySeerrId.set(user.seerr.id, user.rawkoonUserId);
      }
      result.users.skipped++;
      continue;
    }
    if (user.action === "link" && user.rawkoonUserId) {
      try {
        const updated = await touch(db, "users")
          .set({ seerrUserId: user.seerr.id })
          .where("id", "=", user.rawkoonUserId)
          .where("seerrUserId", "is", null)
          .returning("id")
          .executeTakeFirst();
        if (updated) result.users.linked++;
        else result.users.skipped++;
        rawkoonUserBySeerrId.set(user.seerr.id, user.rawkoonUserId);
      } catch (error) {
        if (isUniqueViolation(error)) {
          result.users.skipped++;
          result.users.errors.push(
            `${user.accountEmail}: Seerr user already linked to another Rawkoon account`,
          );
        } else {
          throw error;
        }
      }
      continue;
    }
    try {
      const passwordHash = await hashPassword(randomBytes(32).toString("hex"));
      const created = await db.transaction().execute((trx) =>
        createCredentialUser(trx, {
          email: user.accountEmail,
          passwordHash,
          firstName: user.seerr.displayName || undefined,
          isAdmin: user.mappedIsAdmin,
          locale: "en",
          seerrUserId: user.seerr.id,
        }),
      );
      rawkoonUserBySeerrId.set(user.seerr.id, created.id);
      result.users.created++;
    } catch (error) {
      if (isUniqueViolation(error)) {
        const existing = await db
          .selectFrom("users")
          .select(["id", "seerrUserId"])
          .where("email", "=", user.accountEmail)
          .executeTakeFirst();
        if (existing) {
          if (existing.seerrUserId == null) {
            rawkoonUserBySeerrId.set(user.seerr.id, existing.id);
            await touch(db, "users")
              .set({ seerrUserId: user.seerr.id })
              .where("id", "=", existing.id)
              .where("seerrUserId", "is", null)
              .execute();
            result.users.linked++;
          } else {
            result.users.skipped++;
            result.users.errors.push(
              `${user.accountEmail}: email matches a Rawkoon account already linked to Seerr user ${existing.seerrUserId}`,
            );
          }
        } else {
          result.users.skipped++;
          result.users.errors.push(
            `${user.accountEmail}: could not create account`,
          );
        }
      } else {
        result.users.skipped++;
        result.users.errors.push(
          `${user.accountEmail}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  const region = await getGlobalTmdbRegion();
  const defaultProfiles = {
    movie: await defaultProfileFor("movie"),
    show: await defaultProfileFor("show"),
  };
  const resolveMetadata = createMetadataResolver(config);

  for (const item of plan.requests) {
    if (item.action === "skip" || !item.requester) {
      result.requests.skipped++;
      continue;
    }
    const requesterId = rawkoonUserBySeerrId.get(item.requester.seerrUserId);
    if (!requesterId) {
      result.requests.skipped++;
      result.requests.errors.push(
        `${item.title}: no Rawkoon account for Seerr user ${item.requester.email}`,
      );
      continue;
    }

    const existing = item.existingRequest;
    const existingStatus =
      existing &&
      (existing.status === "pending" ||
        existing.status === "approved" ||
        existing.status === "available")
        ? existing.status
        : null;
    let targetStatus: RequestStatus | "denied" = item.status;
    if (existing?.status === "denied" && item.status !== "available") {
      targetStatus = "denied";
    } else if (existingStatus) {
      targetStatus = higherStatus(item.status, existingStatus);
    }

    let library: LibraryRow | null = item.inLibrary;
    if (!library && existing?.libraryMediaId != null) {
      library =
        (await db
          .selectFrom("libraryMedia")
          .select([
            "id",
            "tmdbId",
            "type",
            "title",
            "year",
            "posterUrl",
            "status",
            "monitored",
          ])
          .where("id", "=", existing.libraryMediaId)
          .executeTakeFirst()) ?? null;
    }

    const seasonState = preservedSeasons(existing, item.seasons);
    let qualityProfileId: number | null = existing?.qualityProfileId ?? null;

    if (targetStatus === "approved" || targetStatus === "available") {
      if (!library) {
        const profileId = defaultProfiles[item.type];
        if (profileId == null) {
          result.requests.errors.push(
            `${item.title}: no quality profile to add to the library`,
          );
        } else {
          try {
            const added = await addOrUpdateLibraryFromTmdb({
              tmdb_id: item.tmdbId,
              type: item.type,
              region,
              qualityProfileId: profileId,
              ...(item.type === "show"
                ? {
                    seasonChoice: {
                      choice:
                        seasonState.seasonMode === "pick" &&
                        seasonState.seasons.length > 0
                          ? {
                              seasonMode: "pick",
                              seasons: seasonState.seasons,
                            }
                          : { seasonMode: "all" },
                      monitorNewSeasons: true,
                    },
                  }
                : {}),
            });
            library = {
              id: added.id,
              tmdbId: added.tmdbId,
              type: added.type,
              title: added.title,
              year: added.year,
              posterUrl: added.posterUrl,
              status: added.status,
              monitored: added.monitored,
            };
            if (qualityProfileId == null) qualityProfileId = profileId;
            result.requests.monitored_added++;
            await touch(db, "libraryMedia")
              .set({ monitored: true })
              .where("id", "=", added.id)
              .execute();
          } catch (error) {
            result.requests.errors.push(
              `${item.title}: could not add monitored library title (${
                error instanceof Error ? error.message : String(error)
              })`,
            );
          }
        }
      } else if (!library.monitored) {
        await touch(db, "libraryMedia")
          .set({ monitored: true })
          .where("id", "=", library.id)
          .execute();
        library = { ...library, monitored: true };
      }
    }

    const createdAt = parseDate(item.createdAt);
    const statusChanged = existing != null && existing.status !== targetStatus;
    const decidedAt = statusChanged
      ? targetStatus === "approved" || targetStatus === "available"
        ? (parseDate(item.updatedAt) ?? new Date())
        : targetStatus === "pending"
          ? null
          : undefined
      : undefined;
    const metadata = library
      ? {
          title: library.title,
          year: library.year,
          posterUrl: library.posterUrl,
        }
      : item.title
        ? { title: item.title, year: item.year, posterUrl: item.posterUrl }
        : await resolveMetadata(item.tmdbId, item.type);
    const libraryMediaId = existing?.libraryMediaId ?? library?.id ?? null;

    try {
      if (existing) {
        await db
          .updateTable("mediaRequests")
          .set({
            title: existing.title || metadata.title,
            year: existing.year ?? metadata.year,
            posterUrl: existing.posterUrl ?? metadata.posterUrl,
            status: targetStatus,
            qualityProfileId,
            libraryMediaId,
            seasons: seasonState.seasons,
            seasonMode: seasonState.seasonMode,
            ...(decidedAt !== undefined ? { decidedAt } : {}),
          })
          .where("id", "=", existing.id)
          .execute();
        result.requests.updated++;
      } else {
        await db
          .insertInto("mediaRequests")
          .values({
            tmdbId: item.tmdbId,
            type: item.type,
            title: metadata.title,
            posterUrl: metadata.posterUrl,
            year: metadata.year,
            requestedById: requesterId,
            status: targetStatus,
            qualityProfileId:
              targetStatus === "approved" || targetStatus === "available"
                ? (qualityProfileId ?? defaultProfiles[item.type])
                : null,
            libraryMediaId,
            seasons: seasonState.seasons,
            seasonMode: seasonState.seasonMode,
            ...(createdAt ? { createdAt } : {}),
            ...(decidedAt !== undefined ? { decidedAt } : {}),
          })
          .execute();
        result.requests.created++;
      }
    } catch (error) {
      result.requests.skipped++;
      result.requests.errors.push(
        `${item.title}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (!plan.watchlistsSupported) return result;

  const existingWatchlist = new Set<string>();
  const mappedUserIds = [
    ...new Set(
      plan.watchlists
        .map((w) => rawkoonUserBySeerrId.get(w.seerrUserId))
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (mappedUserIds.length > 0) {
    const rows = await db
      .selectFrom("watchlistItems")
      .select(["userId", "tmdbId", "mediaType"])
      .where("userId", "in", mappedUserIds)
      .execute();
    for (const row of rows) {
      existingWatchlist.add(`${row.userId}:${row.mediaType}:${row.tmdbId}`);
    }
  }

  for (const list of plan.watchlists) {
    const userId = rawkoonUserBySeerrId.get(list.seerrUserId);
    if (!userId) {
      result.watchlists.skipped += list.items.length;
      result.watchlists.errors.push(
        `No Rawkoon account for Seerr user ${list.seerrUserId}`,
      );
      continue;
    }
    for (const item of list.items) {
      try {
        const metadata = await resolveMetadata(
          item.tmdbId,
          item.type,
          item.title,
        );
        const mediaType = item.type === "movie" ? "movie" : "tv";
        const key = `${userId}:${mediaType}:${item.tmdbId}`;
        const existed = existingWatchlist.has(key);
        await upsertWatchlistItem({
          userId,
          tmdbId: item.tmdbId,
          mediaType,
          title: metadata.title || item.title || `TMDB #${item.tmdbId}`,
          posterUrl: metadata.posterUrl,
          overview: metadata.overview,
          releaseYear: metadata.year,
          voteAverage: metadata.voteAverage,
          isMovie: item.type === "movie",
          movieDate: item.type === "movie" ? metadata.releaseDate : null,
          releaseDateProvided:
            item.type === "movie" && metadata.releaseDate != null,
        });
        if (existed) result.watchlists.updated++;
        else {
          result.watchlists.imported++;
          existingWatchlist.add(key);
        }
      } catch (error) {
        result.watchlists.skipped++;
        result.watchlists.errors.push(
          `${item.title ?? `TMDB #${item.tmdbId}`}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  return result;
}
