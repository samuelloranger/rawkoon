export const queryKeys = {
  auth: {
    all: ["auth"] as const,
    me: ["auth", "me"] as const,
    user: ["auth", "user"] as const,
    passkeyCredentials: ["auth", "passkey-credentials"] as const,
    validateInvitation: (token: string) =>
      [...queryKeys.auth.all, "validate-invitation", token] as const,
    setupStatus: () => [...queryKeys.auth.all, "setup-status"] as const,
    jellyfinProfile: () => [...queryKeys.auth.all, "jellyfin-profile"] as const,
    ssoProviders: () => [...queryKeys.auth.all, "sso-providers"] as const,
    oidcProviders: () => [...queryKeys.auth.all, "oidc-providers"] as const,
  },

  settings: {
    all: ["settings"] as const,
    app: () => [...queryKeys.settings.all, "app"] as const,
  },

  shelves: {
    all: ["shelves"] as const,
    list: (includeAll: boolean) =>
      [...queryKeys.shelves.all, "list", includeAll] as const,
    detail: (id: number) => [...queryKeys.shelves.all, "detail", id] as const,
    seeds: (language: string) =>
      [...queryKeys.shelves.all, "seeds", language] as const,
  },

  // Own root, so invalidating shelf data doesn't refetch the pickers' searches
  shelfPicker: {
    coverSearch: (q: string) => ["shelf-picker", "cover-search", q] as const,
    coverCandidates: (type: string | null, tmdbId: number | null) =>
      ["shelf-picker", "cover-candidates", type, tmdbId] as const,
    tmdbSearch: (q: string) => ["shelf-picker", "tmdb-search", q] as const,
    lookup: (kind: string, q: string) =>
      ["shelf-picker", "lookup", kind, q] as const,
    previewAll: ["shelf-picker", "preview"] as const,
    preview: (shelfId: number, rules: string) =>
      ["shelf-picker", "preview", shelfId, rules] as const,
  },

  books: {
    all: ["books"] as const,
    list: (params?: {
      q?: string;
      kind?: string;
      status?: string;
      page?: number;
      limit?: number;
      sortBy?: string;
      sortDir?: string;
    }) =>
      [
        "books",
        "list",
        params?.q,
        params?.kind,
        params?.status,
        params?.page,
        params?.limit,
        params?.sortBy,
        params?.sortDir,
      ] as const,
    detail: (id: number) => ["books", "detail", id] as const,
    providerSearch: (q: string) => ["books", "provider-search", q] as const,
    editionFiles: (id: number, kind: string) =>
      ["books", "edition-files", id, kind] as const,
    releaseSearch: (id: number, kind: string) =>
      ["books", "release-search", id, kind] as const,
    qualityProfiles: () => ["books", "quality-profiles"] as const,
    authors: () => ["books", "authors"] as const,
    metadataSources: () => ["books", "metadata-sources"] as const,
    progress: () => ["books", "progress"] as const,
    readingProgress: () => ["books", "reading-progress"] as const,
    listeningStats: () => ["books", "listening-stats"] as const,
    manifest: (editionId: number) => ["books", "manifest", editionId] as const,
    discoverySources: () => ["books", "discovery", "sources"] as const,
    discovery: (source: string, list: string) =>
      ["books", "discovery", source, list] as const,
  },

  downloads: {
    all: ["downloads"] as const,
    speed: () => [...queryKeys.downloads.all, "speed"] as const,
    active: () => [...queryKeys.downloads.all, "active"] as const,
    progress: () => [...queryKeys.downloads.all, "progress"] as const,
    seeding: (preview?: boolean) =>
      [...queryKeys.downloads.all, "seeding", preview ?? false] as const,
    orphans: () => [...queryKeys.downloads.all, "orphans"] as const,
    seedRules: () => [...queryKeys.downloads.all, "seed-rules"] as const,
    pendingReleases: () => [...queryKeys.downloads.all, "pending"] as const,
    janitorStats: () => [...queryKeys.downloads.all, "janitor-stats"] as const,
  },

  calendar: {
    subscription: ["calendar", "subscription"] as const,
  },

  dashboard: {
    all: ["dashboard"] as const,
    activities: (limit?: number) =>
      [...queryKeys.dashboard.all, "activities", limit] as const,
    activityFeed: (params?: {
      limit?: number;
      service?: string;
      type?: string;
    }) =>
      [
        ...queryKeys.dashboard.all,
        "activity-feed",
        params?.limit,
        params?.service,
        params?.type,
      ] as const,
    jellyfinNowPlaying: () =>
      [...queryKeys.dashboard.all, "jellyfin-now-playing"] as const,
    upcoming: () => [...queryKeys.dashboard.all, "upcoming"] as const,
    pipeline: () => [...queryKeys.dashboard.all, "pipeline"] as const,
    hero: (titleLanguage: string) =>
      [...queryKeys.dashboard.all, "hero", titleLanguage] as const,
  },

  users: {
    all: ["users"] as const,
    list: () => [...queryKeys.users.all, "list"] as const,
  },

  notifications: {
    all: ["notifications"] as const,
    devices: () => [...queryKeys.notifications.all, "devices"] as const,
    apnsDevices: () =>
      [...queryKeys.notifications.all, "apns-devices"] as const,
    list: (page?: number, limit?: number, read?: boolean) =>
      [...queryKeys.notifications.all, "list", page, limit, read] as const,
    infinite: (limit?: number, read?: boolean) =>
      [...queryKeys.notifications.all, "infinite", limit, read] as const,
    unreadCount: () =>
      [...queryKeys.notifications.all, "unread-count"] as const,
    channels: () => [...queryKeys.notifications.all, "channels"] as const,
    vapidPublicKey: () =>
      [...queryKeys.notifications.all, "vapid-public-key"] as const,
  },

  releases: {
    all: ["releases"] as const,
    list: () => [...queryKeys.releases.all, "list"] as const,
  },

  requests: {
    all: ["requests"] as const,
    list: () => [...queryKeys.requests.all, "list"] as const,
  },

  integrations: {
    all: ["integrations"] as const,
    jellyfin: () => [...queryKeys.integrations.all, "jellyfin"] as const,
    radarr: () => [...queryKeys.integrations.all, "radarr"] as const,
    sonarr: () => [...queryKeys.integrations.all, "sonarr"] as const,
    prowlarr: () => [...queryKeys.integrations.all, "prowlarr"] as const,
    prowlarrIndexers: () =>
      [...queryKeys.integrations.all, "prowlarr", "indexers"] as const,
    jackett: () => [...queryKeys.integrations.all, "jackett"] as const,
    jackettIndexers: () =>
      [...queryKeys.integrations.all, "jackett", "indexers"] as const,
    downloadClient: () =>
      [...queryKeys.integrations.all, "download-client"] as const,
    downloadClientHook: () =>
      [...queryKeys.integrations.all, "download-client", "hook"] as const,
    tmdb: () => [...queryKeys.integrations.all, "tmdb"] as const,
    fanart: () => [...queryKeys.integrations.all, "fanart"] as const,
    aiProvider: () => [...queryKeys.integrations.all, "ai-provider"] as const,
    aiStats: (days: number) =>
      [...queryKeys.integrations.aiProvider(), "stats", days] as const,
    aiCalls: (page: number, feature: string, status: string) =>
      [
        ...queryKeys.integrations.aiProvider(),
        "calls",
        page,
        feature,
        status,
      ] as const,
    googleBooks: () => [...queryKeys.integrations.all, "googlebooks"] as const,
    nytBooks: () => [...queryKeys.integrations.all, "nyt"] as const,
    audnexus: () => [...queryKeys.integrations.all, "audnexus"] as const,
    seerr: () => [...queryKeys.integrations.all, "seerr"] as const,
  },

  admin: {
    all: ["admin"] as const,
    users: () => [...queryKeys.admin.all, "users"] as const,
    jellyfinUsers: () => [...queryKeys.admin.all, "jellyfin-users"] as const,
    invitations: () => [...queryKeys.admin.all, "invitations"] as const,
    export: () => [...queryKeys.admin.all, "export"] as const,
    sessions: () => [...queryKeys.admin.all, "sessions"] as const,
    webPush: () => [...queryKeys.admin.all, "web-push"] as const,
    apiKeys: () => [...queryKeys.admin.all, "api-keys"] as const,
    scheduledJobs: () => [...queryKeys.admin.all, "scheduled-jobs"] as const,
    doctor: () => [...queryKeys.admin.all, "doctor"] as const,
    databaseBackups: () =>
      [...queryKeys.admin.all, "database-backups"] as const,
    libraryHealth: () => [...queryKeys.admin.all, "library-health"] as const,
    // Under libraryHealth, so refreshing the run refreshes the ignored list too.
    libraryHealthIgnores: () =>
      [...queryKeys.admin.libraryHealth(), "ignores"] as const,
    testEmailTemplates: () =>
      [...queryKeys.admin.all, "test-email-templates"] as const,
    queueJobs: (queue: string, status?: string) =>
      [...queryKeys.admin.all, "queue-jobs", queue, status] as const,
    jobHistory: () => [...queryKeys.admin.all, "job-history"] as const,
  },

  medias: {
    all: ["medias"] as const,
    similar: (tmdbId: number, type: "movie" | "tv") =>
      [...queryKeys.medias.all, "similar", tmdbId, type] as const,
    tmdbSearch: (
      query: string,
      language?: string,
      kind?: "movie" | "tv" | "any",
    ) =>
      [
        ...queryKeys.medias.all,
        "tmdb-search",
        query,
        language ?? "en-US",
        kind ?? "any",
      ] as const,
    interactiveSearch: (
      query: string,
      libraryMediaId?: number | null,
      season?: number | "complete" | null,
    ) =>
      [
        ...queryKeys.medias.all,
        "interactive-search",
        query,
        libraryMediaId ?? null,
        season ?? null,
      ] as const,
    aiPick: (
      title: string,
      year: number | null,
      mediaType: "movie" | "tv",
      releaseKeys: string,
      libraryMediaId: number | null = null,
      season: number | null = null,
      episode: number | null = null,
    ) =>
      [
        ...queryKeys.medias.all,
        "ai-pick",
        title,
        year,
        mediaType,
        releaseKeys,
        libraryMediaId,
        season,
        episode,
      ] as const,
    providers: (mediaType: "movie" | "tv", tmdbId: number, language?: string) =>
      [
        ...queryKeys.medias.all,
        "providers",
        mediaType,
        tmdbId,
        language ?? "en-US",
      ] as const,
    streamingProviders: (type?: "movie" | "tv", language?: string) =>
      [
        ...queryKeys.medias.all,
        "streaming-providers",
        type ?? "movie",
        language ?? "en-US",
      ] as const,
    trailer: (mediaType: "movie" | "tv", tmdbId: number, language?: string) =>
      [
        ...queryKeys.medias.all,
        "trailer",
        mediaType,
        tmdbId,
        language ?? "en-US",
      ] as const,
    genres: (type: "movie" | "tv", language?: string) =>
      [...queryKeys.medias.all, "genres", type, language ?? "en-US"] as const,
    ratings: (mediaType: "movie" | "tv", tmdbId: number, language?: string) =>
      [
        ...queryKeys.medias.all,
        "ratings",
        mediaType,
        tmdbId,
        language ?? "en-US",
      ] as const,
    credits: (mediaType: "movie" | "tv", tmdbId: number, language?: string) =>
      [
        ...queryKeys.medias.all,
        "credits",
        mediaType,
        tmdbId,
        language ?? "en-US",
      ] as const,
    tmdbDetails: (
      mediaType: "movie" | "tv",
      tmdbId: number,
      language?: string,
    ) =>
      [
        ...queryKeys.medias.all,
        "tmdb-details",
        mediaType,
        tmdbId,
        language ?? "en-US",
      ] as const,
    watchlist: () => [...queryKeys.medias.all, "watchlist"] as const,
    discoverDeck: () => [...queryKeys.medias.all, "discover-deck"] as const,
    missingCollections: (language?: string) =>
      [
        ...queryKeys.medias.all,
        "missing-collections",
        language ?? "en-US",
      ] as const,
    modalData: (mediaType: "movie" | "tv", tmdbId: number, language?: string) =>
      [
        ...queryKeys.medias.all,
        "modal",
        "v2",
        mediaType,
        tmdbId,
        language ?? "en-US",
      ] as const,
    modalDataAll: (mediaType: "movie" | "tv", tmdbId: number) =>
      [...queryKeys.medias.all, "modal", "v2", mediaType, tmdbId] as const,
    discover: (params: {
      type: "movie" | "tv";
      provider_id?: number | null;
      genre_id?: number | null;
      sort_by?: string;
      page?: number;
      language?: string;
      original_language?: string | null;
    }) =>
      [
        ...queryKeys.medias.all,
        "discover",
        params.type,
        params.provider_id ?? null,
        params.genre_id ?? null,
        params.sort_by ?? "popularity.desc",
        params.page ?? 1,
        params.language ?? "en-US",
        params.original_language ?? null,
      ] as const,
  },

  search: {
    all: ["search"] as const,
    quick: (query: string) =>
      [...queryKeys.search.all, "quick", query] as const,
  },

  transcode: {
    all: ["transcode"] as const,
    capabilities: () => [...queryKeys.transcode.all, "capabilities"] as const,
    estimate: (selection: unknown, settings: string) =>
      [...queryKeys.transcode.all, "estimate", selection, settings] as const,
    jobs: (status: "active" | "history") =>
      [...queryKeys.transcode.all, "jobs", status] as const,
    settings: () => [...queryKeys.transcode.all, "settings"] as const,
    summary: () => [...queryKeys.transcode.all, "summary"] as const,
  },
  clips: {
    all: ["clips"] as const,
    settings: () => [...queryKeys.clips.all, "settings"] as const,
    progress: () => [...queryKeys.clips.all, "progress"] as const,
    media: (mediaId: number) =>
      [...queryKeys.clips.all, "media", mediaId] as const,
  },
  home: {
    landed: () => ["home", "landed"] as const,
  },
  library: {
    all: ["library"] as const,
    infinite: (filters?: {
      type?: string;
      status?: string;
      q?: string;
      language?: string;
      sortBy?: string;
      sortDir?: string;
      titleLanguage?: string;
    }) => [...queryKeys.library.all, "infinite", filters] as const,
    item: (id: number, titleLanguage?: string) =>
      [...queryKeys.library.all, "item", id, titleLanguage] as const,
    artwork: (id: number, kind: string) =>
      [...queryKeys.library.all, "artwork", id, kind] as const,
    recentlyAdded: (limit: number, titleLanguage?: string) =>
      [
        ...queryKeys.library.all,
        "recently-added",
        limit,
        titleLanguage,
      ] as const,
    files: (id: number | null) =>
      [...queryKeys.library.all, "files", id] as const,
    episodes: (id: number) =>
      [...queryKeys.library.all, "episodes", id] as const,
    downloads: (id: number) =>
      [...queryKeys.library.all, "downloads", id] as const,
    downloadsImport: () =>
      [...queryKeys.library.all, "downloads-import"] as const,
    // Nested under the settings key so a settings save also refreshes the checklist.
    grabReadiness: () =>
      [
        ...queryKeys.library.all,
        "post-processing-settings",
        "grab-readiness",
      ] as const,
    postProcessingSettings: () =>
      [...queryKeys.library.all, "post-processing-settings"] as const,
    languageTags: () => [...queryKeys.library.all, "language-tags"] as const,
    reindexLanguagesStatus: () =>
      [...queryKeys.library.all, "reindex-languages-status"] as const,
    remuxFileStatus: (fileId: number) =>
      [...queryKeys.library.all, "remux-file-status", fileId] as const,
    attention: () => [...queryKeys.library.all, "attention"] as const,
    rssStatus: () => [...queryKeys.library.all, "rss-status"] as const,
    downloadHistory: (params?: {
      page?: number;
      status?: string;
      days?: number;
    }) => [...queryKeys.library.all, "download-history", params] as const,
    downloadHistoryStats: () =>
      [...queryKeys.library.all, "download-history-stats"] as const,
    stats: () => [...queryKeys.library.all, "stats"] as const,
    growth: (isAdmin: boolean) =>
      [
        ...queryKeys.library.all,
        "growth",
        isAdmin ? "admin" : "member",
      ] as const,
  },

  qualityProfiles: {
    all: ["quality-profiles"] as const,
    list: () => [...queryKeys.qualityProfiles.all, "list"] as const,
  },

  customFormats: {
    all: ["custom-formats"] as const,
    list: () => [...queryKeys.customFormats.all, "list"] as const,
  },

  blocklist: {
    all: ["blocklist"] as const,
    list: (source?: "auto" | "manual") =>
      [...queryKeys.blocklist.all, "list", source ?? "all"] as const,
  },

  indexerManager: {
    all: ["indexer-manager"] as const,
    indexers: () => [...queryKeys.indexerManager.all, "indexers"] as const,
  },
} as const;
