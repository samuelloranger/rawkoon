import Foundation
import Observation
import RawkoonKit
import SwiftUI

enum ReleaseSearchSort: String, CaseIterable, Identifiable {
    case quality, seeders, age, size, title

    var id: String {
        rawValue
    }

    var title: LocalizedStringKey {
        switch self {
        case .quality: "Profile score"
        case .seeders: "Seeders"
        case .age: "Age"
        case .size: "Size"
        case .title: "Title"
        }
    }

    var sortKey: InteractiveSearchLogic.SortKey {
        switch self {
        case .quality: .quality
        case .seeders: .seeders
        case .age: .age
        case .size: .size
        case .title: .title
        }
    }
}

/// View-local filtering and ordering; none of these settings refetch the server.
@MainActor
@Observable
final class ReleaseSearchFilters {
    var filterQuery = ""
    var hideRejected = true
    var showPacksOnly = false
    var sortBy: ReleaseSearchSort
    var sortAscending = false
    var includedTrackers: Set<String> = []
    var excludedTrackers: Set<String> = []
    var includedLanguages: Set<String> = []

    init(libraryMediaId: Int?) {
        sortBy = libraryMediaId == nil ? .seeders : .quality
    }

    var hasActiveFilters: Bool {
        !includedTrackers.isEmpty || !excludedTrackers.isEmpty || !includedLanguages.isEmpty
    }

    func resetView() {
        hideRejected = false
        includedTrackers.removeAll()
        excludedTrackers.removeAll()
        includedLanguages.removeAll()
    }

    func sortOptions(for releases: [ReleaseItem]) -> [ReleaseSearchSort] {
        let hasQuality = releases.contains { $0.qualityScore != nil }
        return hasQuality ? ReleaseSearchSort.allCases : ReleaseSearchSort.allCases.filter { $0 != .quality }
    }

    func trackerOptions(for releases: [ReleaseItem]) -> [InteractiveSearchLogic.FilterOption] {
        InteractiveSearchLogic.trackerOptions(indexers: releases.map(\.indexer))
    }

    func languageOptions(for releases: [ReleaseItem]) -> [InteractiveSearchLogic.FilterOption] {
        InteractiveSearchLogic.languageOptions(languageLists: releases.map(\.languages))
    }

    func sortedReleases(in session: ReleaseSearchSession) -> [ReleaseItem] {
        let options = sortOptions(for: session.releases)
        let effectiveSort: ReleaseSearchSort = options.contains(sortBy) ? sortBy : .seeders
        return InteractiveSearchLogic.sortReleases(
            filteredReleases(in: session),
            by: effectiveSort.sortKey,
            dir: sortAscending ? .asc : .desc
        )
    }

    /// Releases the season or complete-series search itself narrows to; not something "Show" can undo.
    private func searchScoped(_ session: ReleaseSearchSession) -> [ReleaseItem] {
        guard session.selectedSeason != nil || session.completeSeries else { return session.releases }
        return session.releases.filter { $0.isSeasonPack == true || $0.isCompleteSeries == true }
    }

    /// How many loaded releases the user's own filters are hiding right now.
    func hiddenCount(in session: ReleaseSearchSession) -> Int {
        max(0, searchScoped(session).count - filteredReleases(in: session).count)
    }

    /// One tap on "Show": every filter the user can set goes back to showing everything.
    func revealHidden() {
        hideRejected = false
        showPacksOnly = false
        filterQuery = ""
        includedTrackers.removeAll()
        excludedTrackers.removeAll()
        includedLanguages.removeAll()
    }

    func filteredReleases(in session: ReleaseSearchSession) -> [ReleaseItem] {
        let expectedTitle = InteractiveSearchLogic.stripTitleSuffixes(
            session.searchQuery, movieYear: session.mediaYear
        )
        let normalizedFilter = InteractiveSearchLogic.normalizeKey(filterQuery)
        return searchScoped(session).filter { release in
            if hideRejected, isRejected(release, expectedTitle: expectedTitle, session: session) {
                return false
            }
            if showPacksOnly, !(release.isSeasonPack == true || release.isCompleteSeries == true) {
                return false
            }
            let trackerKey = trackerKey(for: release)
            if !includedTrackers.isEmpty, !includedTrackers.contains(trackerKey) {
                return false
            }
            if excludedTrackers.contains(trackerKey) {
                return false
            }
            if languagesExcluded(for: release) {
                return false
            }
            if normalizedFilter.isEmpty {
                return true
            }
            let haystack = InteractiveSearchLogic.normalizeKey("\(release.title) \(release.indexer ?? "")")
            return haystack.contains(normalizedFilter)
        }
    }

    private func isRejected(
        _ release: ReleaseItem, expectedTitle: String, session: ReleaseSearchSession
    ) -> Bool {
        // A language fallback is "rejected" only for its language; it has its own group instead.
        if release.rejected == true {
            return release.languageFallback != true
        }
        guard session.libraryMediaId == nil, !expectedTitle.isEmpty else { return false }
        return InteractiveSearchLogic.isClientRejected(
            releaseTitle: release.title, expectedTitle: expectedTitle,
            expectedYear: session.mediaYear
        )
    }

    private func languagesExcluded(for release: ReleaseItem) -> Bool {
        guard !includedLanguages.isEmpty else { return false }
        return languageKeys(for: release).isDisjoint(with: includedLanguages)
    }

    private func trackerKey(for release: ReleaseItem) -> String {
        let trimmed = release.indexer?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty
            ? InteractiveSearchLogic.unknownTrackerKey
            : InteractiveSearchLogic.normalizeKey(trimmed)
    }

    private func languageKeys(for release: ReleaseItem) -> Set<String> {
        if release.languages.isEmpty {
            return [InteractiveSearchLogic.unknownLanguageKey]
        }
        return Set(release.languages.map { InteractiveSearchLogic.normalizeKey($0) })
    }
}
