import Foundation

/// Pure, Linux-testable port of the web interactive-search client logic
/// (`apps/web/src/lib/utils/interactive-search.ts`). Behavior parity with the
/// web picker is the contract: constants and thresholds are copied verbatim.
public enum InteractiveSearchLogic {
    public static let unknownTrackerKey = "__unknown_tracker__"
    public static let unknownLanguageKey = "__unknown_language__"

    /// The 29 stop words excluded from distinctive-title matching, verbatim from
    /// `interactive-search.ts`.
    public static let stopWords: Set<String> = [
        "the", "and", "for", "are", "but", "not", "all", "can", "had", "her",
        "was", "one", "our", "out", "has", "him", "his", "how", "its", "let",
        "new", "now", "old", "see", "two", "way", "who", "did", "via",
    ]

    // MARK: Normalization

    /// Strip canonical combining marks (Unicode NFD → drop `\p{Mn}`).
    private static func stripMarks(_ value: String) -> String {
        String(String.UnicodeScalarView(
            value.decomposedStringWithCanonicalMapping.unicodeScalars
                .filter { $0.properties.generalCategory != .nonspacingMark }
        ))
    }

    /// `normalizeFilterKey`: NFD → strip marks → trim → lowercase. Punctuation is
    /// kept (used for tracker/language keys and the client filter haystack).
    public static func normalizeKey(_ value: String) -> String {
        stripMarks(value).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    /// Match normalization: NFD → strip marks → lowercase → collapse every run of
    /// non-alphanumeric characters to a single space (used for title/year checks).
    public static func normalizeForMatch(_ value: String) -> String {
        let lowered = stripMarks(value).lowercased()
        var out = ""
        var lastWasSpace = false
        for ch in lowered {
            if ch.isLetter || ch.isNumber {
                out.append(ch)
                lastWasSpace = false
            } else if !lastWasSpace {
                out.append(" ")
                lastWasSpace = true
            }
        }
        return out
    }

    /// Port of the shared `searchQueryTitle`: drops an SxxExx / Sxx suffix, and a trailing year only
    /// when it is the movie's own ("Blade Runner 2049" keeps its year).
    public static func stripTitleSuffixes(_ value: String, movieYear: Int? = nil) -> String {
        var result = value.trimmingCharacters(in: .whitespacesAndNewlines)
        for pattern in [#"\s+[Ss]\d{1,2}[Ee]\d{1,3}\s*$"#, #"\s+[Ss]\d{1,2}\s*$"#] {
            if let range = result.range(of: pattern, options: .regularExpression) {
                result.removeSubrange(range)
            }
        }
        if let range = result.range(of: #"\s+(?:19|20)\d{2}\s*$"#, options: .regularExpression),
           let year = Int(result[range].trimmingCharacters(in: .whitespacesAndNewlines)),
           movieYear.map({ abs(year - $0) <= 1 }) ?? true
        {
            result.removeSubrange(range)
        }
        return result.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Distinctive words of a title: normalized, length ≥ 3, not a stop word.
    public static func distinctiveWords(_ title: String) -> [String] {
        normalizeForMatch(title)
            .split(separator: " ")
            .map(String.init)
            .filter { $0.count >= 3 && !stopWords.contains($0) }
    }

    // MARK: Client rejection heuristic

    /// Client-side rejection for Prowlarr results (no arr-side rejection):
    /// rejects when the release title carries a mismatched year, or when it is
    /// missing more than 30% of the expected title's distinctive words.
    /// (`interactive-search.ts:219-252`.)
    public static func isClientRejected(
        releaseTitle: String,
        expectedTitle: String,
        expectedYear: Int?
    ) -> Bool {
        let normalizedRelease = normalizeForMatch(releaseTitle)

        if let expectedYear, expectedYear != 0,
           !releaseYearFits(releaseTitle: releaseTitle, movieYear: expectedYear, movieTitles: [expectedTitle])
        {
            return true
        }

        let titleWords = distinctiveWords(expectedTitle)
        if titleWords.isEmpty {
            return false
        } // title too short to judge

        let matchCount = titleWords.filter { normalizedRelease.contains($0) }.count
        let threshold = Int((Double(titleWords.count) * 0.7).rounded(.up))
        return matchCount < threshold
    }

    /// Port of the shared `releaseYearFits`: any year outside the title within one of the movie's fits,
    /// and so does a release naming no other year.
    private static func releaseYearFits(releaseTitle: String, movieYear: Int, movieTitles: [String]) -> Bool {
        let titleYears = Set(movieTitles.flatMap(yearTokens))
        let years = yearTokens(releaseTitle).filter { !titleYears.contains($0) }
        return years.isEmpty || years.contains { abs($0 - movieYear) <= 1 }
    }

    /// Years bounded by non-alphanumerics, so "1920x1080" and "2000kbps" are not years.
    private static func yearTokens(_ value: String) -> [Int] {
        let pattern = #"(?<![0-9A-Za-z])(?:19|20)[0-9]{2}(?![0-9A-Za-z])"#
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
        let range = NSRange(value.startIndex..., in: value)
        return regex.matches(in: value, range: range).compactMap { match in
            Range(match.range, in: value).flatMap { Int(value[$0]) }
        }
    }

    // MARK: Sorting

    public enum SortKey: String, Sendable, CaseIterable {
        case quality, seeders, age, size, title
    }

    public enum SortDir: String, Sendable {
        case asc, desc
    }

    /// Sort exactly like `filterAndSortReleases` (`interactive-search.ts:319-340`):
    /// quality sinks rejected rows first then orders by score, then most seeders; other keys use null
    /// sentinels with a title tie-break; `sortDir` flips non-quality comparators.
    public static func sortReleases<T: InteractiveSortable>(
        _ releases: [T],
        by sortBy: SortKey,
        dir: SortDir
    ) -> [T] {
        releases.sorted { a, b in
            switch sortBy {
            case .quality:
                let aRej = a.rejectedFlag
                let bRej = b.rejectedFlag
                if aRej != bRej {
                    return !aRej
                } // non-rejected first
                let av = a.qualityScoreValue ?? -Double(Int.max)
                let bv = b.qualityScoreValue ?? -Double(Int.max)
                if av != bv {
                    return dir == .desc ? av > bv : av < bv
                }
                return compareInt(a.seedersValue ?? -1, b.seedersValue ?? -1, a.titleValue, b.titleValue, .desc)
            case .seeders:
                return compareInt(a.seedersValue ?? -1, b.seedersValue ?? -1, a.titleValue, b.titleValue, dir)
            case .age:
                return compareInt(a.ageValue ?? Int.max, b.ageValue ?? Int.max, a.titleValue, b.titleValue, dir)
            case .size:
                return compareInt(a.sizeBytesValue ?? -1, b.sizeBytesValue ?? -1, a.titleValue, b.titleValue, dir)
            case .title:
                // Title sort is itself the comparator; dir flips it.
                let asc = titleLess(a.titleValue, b.titleValue)
                if a.titleValue == b.titleValue {
                    return false
                }
                return dir == .asc ? asc : !asc
            }
        }
    }

    private static func compareInt(
        _ av: Int, _ bv: Int, _ at: String, _ bt: String, _ dir: SortDir
    ) -> Bool {
        if av == bv {
            return titleLess(at, bt)
        }
        return dir == .asc ? av < bv : av > bv
    }

    /// Deterministic, case-insensitive title tie-break (approximates `localeCompare`).
    private static func titleLess(_ a: String, _ b: String) -> Bool {
        a.lowercased() < b.lowercased()
    }

    // MARK: Filter option derivation

    public struct FilterOption: Equatable, Sendable, Identifiable {
        public let key: String
        public let label: String
        public var id: String {
            key
        }

        public init(key: String, label: String) {
            self.key = key
            self.label = label
        }
    }

    /// Distinct tracker options from loaded results, alphabetical by label, with an
    /// `__unknown_tracker__` bucket for blank indexers.
    public static func trackerOptions(indexers: [String?]) -> [FilterOption] {
        options(from: indexers.map { indexer in
            let trimmed = indexer?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return trimmed.isEmpty ? nil : trimmed
        }, unknownKey: unknownTrackerKey, unknownLabel: "Unknown")
    }

    /// Distinct language options from loaded results, alphabetical by label, with an
    /// `__unknown_language__` bucket for releases that list no languages.
    public static func languageOptions(languageLists: [[String]]) -> [FilterOption] {
        var values: [String?] = []
        for list in languageLists {
            if list.isEmpty {
                values.append(nil)
            } else {
                values.append(contentsOf: list.map { $0 as String? })
            }
        }
        return options(from: values, unknownKey: unknownLanguageKey, unknownLabel: "Unknown")
    }

    private static func options(
        from values: [String?], unknownKey: String, unknownLabel: String
    ) -> [FilterOption] {
        var byKey: [String: String] = [:]
        for value in values {
            guard let value, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                byKey[unknownKey] = unknownLabel
                continue
            }
            let key = normalizeKey(value)
            if byKey[key] == nil {
                byKey[key] = value
            }
        }
        return byKey
            .map { FilterOption(key: $0.key, label: $0.value) }
            .sorted { $0.label.lowercased() < $1.label.lowercased() }
    }
}

// MARK: Language / title picker (Phase 5)

public extension InteractiveSearchLogic {
    /// Languages offered in the search-title picker beyond the platform,
    /// English, French, and original-language titles — verbatim from
    /// `interactive-search.ts` `COMMON_TITLE_LANGUAGES`.
    static let commonTitleLanguages = ["es", "de", "it", "pt", "ja", "ko", "zh", "ru"]

    /// One TMDB per-language title fed to `buildTitleOptions`.
    struct TitleTranslationInput: Sendable {
        public let languageCode: String
        public let title: String
        public init(languageCode: String, title: String) {
            self.languageCode = languageCode
            self.title = title
        }
    }

    /// A resolved search-title option for the picker.
    struct TitleOption: Equatable, Sendable, Identifiable {
        public let languageCode: String
        public let query: String
        public let isOriginal: Bool
        public var id: String {
            query
        }

        public init(languageCode: String, query: String, isOriginal: Bool) {
            self.languageCode = languageCode
            self.query = query
            self.isOriginal = isOriginal
        }
    }

    /// Ordered search-title options (`buildTitleOptions`, `interactive-search.ts:58-157`),
    /// ported verbatim: platform title first (the default), English & French pinned,
    /// then the original-language title, then the common allowlist — each only when a
    /// non-empty title exists, deduped by lowercased query. Secondary titles need ≥2
    /// chars; the platform title is always kept.
    static func buildTitleOptions(
        localized: String,
        localizedLanguage: String,
        original: String?,
        originalLanguage: String?,
        translations: [TitleTranslationInput],
        suffix: String = ""
    ) -> [TitleOption] {
        let platform = localizedLanguage.lowercased()
        let originalLang = (originalLanguage ?? "").lowercased()

        var translationByLang: [String: String] = [:]
        for entry in translations {
            let code = entry.languageCode.lowercased()
            let title = entry.title.trimmingCharacters(in: .whitespacesAndNewlines)
            if !code.isEmpty, !title.isEmpty, translationByLang[code] == nil {
                translationByLang[code] = title
            }
        }

        struct Candidate {
            let languageCode: String
            let title: String?
            let isOriginal: Bool
            let isPlatform: Bool
        }

        // Library titles are persisted in the English slot, but the stored text
        // can actually be any language's title — a title added under a
        // non-English locale, or a foreign film whose English slot falls back to
        // the original. Detect the real language by matching the stored title
        // against the original title and the per-language translations, and
        // label the default option by that language instead of the slot.

        func normalizeTitle(_ value: String) -> String {
            value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        }
        let localizedKey = normalizeTitle(localized)
        var detectedLanguage: String?
        if !localizedKey.isEmpty {
            let originalKey = normalizeTitle(original ?? "")
            if !originalLang.isEmpty, !originalKey.isEmpty, originalKey == localizedKey {
                detectedLanguage = originalLang
            } else {
                for entry in translations {
                    if normalizeTitle(entry.title) == localizedKey {
                        detectedLanguage = entry.languageCode.lowercased()
                        break
                    }
                }
            }
        }
        let platformLanguage = (detectedLanguage.map { $0 != platform ? $0 : platform }) ?? platform
        // The default is the original only when its real language is the original.
        let localizedIsOriginal = platformLanguage != platform && platformLanguage == originalLang

        let coveredCodes = Set([platformLanguage, originalLang].filter { !$0.isEmpty })

        var candidates: [Candidate] = [
            Candidate(languageCode: platformLanguage, title: localized, isOriginal: localizedIsOriginal, isPlatform: true),
        ]
        for code in ["en", "fr"] where !coveredCodes.contains(code) {
            candidates.append(Candidate(languageCode: code, title: translationByLang[code], isOriginal: false, isPlatform: false))
        }
        if !originalLang.isEmpty {
            let originalTitle = original?.trimmingCharacters(in: .whitespacesAndNewlines)
            let resolved = (originalTitle?.isEmpty == false ? originalTitle : nil) ?? translationByLang[originalLang]
            candidates.append(Candidate(languageCode: originalLang, title: resolved, isOriginal: true, isPlatform: false))
        }
        for code in commonTitleLanguages where !coveredCodes.contains(code) {
            candidates.append(Candidate(languageCode: code, title: translationByLang[code], isOriginal: false, isPlatform: false))
        }

        var options: [TitleOption] = []
        var seenQueries = Set<String>()
        for candidate in candidates {
            let base = candidate.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let minLength = candidate.isPlatform ? 1 : 2
            if base.isEmpty || base.count < minLength {
                continue
            }
            let query = base + suffix
            let dedupeKey = query.lowercased()
            if seenQueries.contains(dedupeKey) {
                continue
            }
            seenQueries.insert(dedupeKey)
            options.append(TitleOption(languageCode: candidate.languageCode, query: query, isOriginal: candidate.isOriginal))
        }
        return options
    }
}

/// Minimal shape `sortReleases` needs; `ReleaseItem` conforms in the app target.
public protocol InteractiveSortable {
    var qualityScoreValue: Double? { get }
    var seedersValue: Int? { get }
    var ageValue: Int? { get }
    var sizeBytesValue: Int? { get }
    var titleValue: String { get }
    var rejectedFlag: Bool { get }
}
