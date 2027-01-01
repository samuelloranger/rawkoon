import type { AiringState } from "./library";

interface QuickSearchMedia {
  id: number;
  title: string;
  type: string; // "movie" | "show"
  year: number | null;
  status: string; // "wanted" | "downloading" | "downloaded" | "skipped"
  airing_state: AiringState | null;
}

interface QuickSearchBook {
  id: number;
  title: string;
  authors: string[];
  year: number | null;
}

interface QuickSearchUser {
  id: number;
  name: string;
  // Admins only: members never receive other users' emails.
  email?: string;
}

export interface QuickSearchResponse {
  medias: QuickSearchMedia[];
  books: QuickSearchBook[];
  users: QuickSearchUser[];
}
