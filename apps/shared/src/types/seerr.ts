export interface SeerrIntegration {
  type: "seerr";
  enabled: boolean;
  website_url: string;
  /** Always empty: the stored key is never sent back to the client. */
  api_key: string;
  /** Whether a key is stored, so the form can keep it when the field is blank. */
  api_key_set: boolean;
}

export interface SeerrIntegrationUpdateResponse {
  success: boolean;
  integration: SeerrIntegration;
}

type SeerrImportStatus = "pending" | "approved" | "available";

export interface SeerrUserPreview {
  seerr_user_id: number;
  email: string;
  display_name: string;
  action: "create" | "link" | "linked" | "conflict";
  rawkoon_user_id: string | null;
  seerr_permissions: number;
  mapped_is_admin: boolean;
  permission_differences: string[];
}

export interface SeerrRequestPreview {
  seerr_request_ids: number[];
  tmdb_id: number;
  type: "movie" | "show";
  title: string;
  year: number | null;
  poster_url: string | null;
  status: SeerrImportStatus;
  requester: {
    seerr_user_id: number;
    email: string;
    display_name: string;
    rawkoon_user_id: string | null;
  };
  seasons: number[];
  in_library: boolean;
  action: "create" | "update" | "monitor" | "skip";
}

interface SeerrWatchlistPreview {
  supported: boolean;
  total: number;
  by_user: Array<{
    seerr_user_id: number;
    email: string;
    display_name: string;
    count: number;
  }>;
  warnings: string[];
}

export interface SeerrImportPreview {
  version: string | null;
  users: {
    total: number;
    create: number;
    link: number;
    linked: number;
    conflict: number;
    admins: number;
    permission_differences: number;
    items: SeerrUserPreview[];
  };
  requests: {
    total: number;
    pending: number;
    approved: number;
    available: number;
    skipped_declined: number;
    skipped_4k: number;
    skipped_blocklisted: number;
    warnings: string[];
    merged_duplicates: number;
    matched_in_library: number;
    unmatched: number;
    items: SeerrRequestPreview[];
    unmatched_titles: Array<{
      tmdb_id: number;
      type: "movie" | "show";
      title: string;
    }>;
  };
  watchlists: SeerrWatchlistPreview;
}

export interface SeerrImportResult {
  users: {
    created: number;
    linked: number;
    skipped: number;
    errors: string[];
  };
  requests: {
    created: number;
    updated: number;
    monitored_added: number;
    skipped: number;
    skipped_4k: number;
    skipped_blocklisted: number;
    warnings: string[];
    errors: string[];
  };
  watchlists: {
    supported: boolean;
    imported: number;
    updated: number;
    skipped: number;
    warnings: string[];
    errors: string[];
  };
}

export interface SeerrImportPreviewResponse {
  preview: SeerrImportPreview;
}

export interface SeerrImportApplyResponse {
  result: SeerrImportResult;
}
