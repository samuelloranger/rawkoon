import type { SeerrIntegrationConfig } from "@rawkoon/api/utils/integrations/types";
import type {
  SeerrImportPreview,
  SeerrRequestPreview,
  SeerrUserPreview,
} from "@rawkoon/shared/types";
import {
  type Plan,
  type RequestStatus,
  loadPlan,
} from "@rawkoon/api/services/seerr/seerrPlan";

function toPreview(plan: Plan): SeerrImportPreview {
  const userItems: SeerrUserPreview[] = plan.users.map((user) => ({
    seerr_user_id: user.seerr.id,
    email: user.accountEmail,
    display_name: user.seerr.displayName,
    action: user.action,
    rawkoon_user_id: user.rawkoonUserId,
    seerr_permissions: user.seerr.permissions,
    mapped_is_admin: user.mappedIsAdmin,
    permission_differences: user.permissionDifferences,
  }));

  const requestItems: SeerrRequestPreview[] = plan.requests.map((request) => ({
    seerr_request_ids: request.requestIds,
    tmdb_id: request.tmdbId,
    type: request.type,
    title: request.title,
    year: request.year,
    poster_url: request.posterUrl,
    status: request.status,
    requester: request.requester
      ? {
          seerr_user_id: request.requester.seerrUserId,
          email: request.requester.email,
          display_name: request.requester.displayName,
          rawkoon_user_id:
            plan.users.find(
              (u) => u.seerr.id === request.requester?.seerrUserId,
            )?.rawkoonUserId ?? null,
        }
      : {
          seerr_user_id: 0,
          email: "",
          display_name: "Unknown",
          rawkoon_user_id: null,
        },
    seasons: request.seasons,
    in_library: Boolean(request.inLibrary),
    action: request.action,
  }));

  const counts: Record<RequestStatus, number> = {
    pending: 0,
    approved: 0,
    available: 0,
  };
  for (const request of requestItems) counts[request.status]++;
  const unmatchedTitles = requestItems
    .filter((request) => !request.in_library)
    .map((request) => ({
      tmdb_id: request.tmdb_id,
      type: request.type,
      title: request.title,
    }));

  return {
    version: plan.version,
    users: {
      total: userItems.length,
      create: userItems.filter((u) => u.action === "create").length,
      link: userItems.filter((u) => u.action === "link").length,
      linked: userItems.filter((u) => u.action === "linked").length,
      conflict: userItems.filter((u) => u.action === "conflict").length,
      admins: userItems.filter((u) => u.mapped_is_admin).length,
      permission_differences: userItems.filter(
        (u) => u.permission_differences.length > 0,
      ).length,
      items: userItems,
    },
    requests: {
      total: requestItems.length,
      pending: counts.pending,
      approved: counts.approved,
      available: counts.available,
      skipped_declined: plan.skippedDeclined,
      skipped_4k: plan.skipped4k,
      skipped_blocklisted: plan.skippedBlocklisted,
      warnings: plan.requestWarnings,
      merged_duplicates: plan.mergedDuplicates,
      matched_in_library: requestItems.filter((r) => r.in_library).length,
      unmatched: unmatchedTitles.length,
      items: requestItems,
      unmatched_titles: unmatchedTitles,
    },
    watchlists: {
      supported: plan.watchlistsSupported,
      warnings: plan.watchlistsSupported ? plan.watchlistWarnings : [],
      total: plan.watchlists.reduce((sum, w) => sum + w.items.length, 0),
      by_user: plan.watchlists
        .filter((w) => w.items.length > 0)
        .map((w) => {
          const user = plan.users.find((u) => u.seerr.id === w.seerrUserId);
          return {
            seerr_user_id: w.seerrUserId,
            email: user?.seerr.email ?? `Seerr user ${w.seerrUserId}`,
            display_name:
              user?.seerr.displayName ?? `Seerr user ${w.seerrUserId}`,
            count: w.items.length,
          };
        }),
    },
  };
}

export async function previewSeerrImport(
  config: SeerrIntegrationConfig,
): Promise<SeerrImportPreview> {
  return toPreview(await loadPlan(config));
}
