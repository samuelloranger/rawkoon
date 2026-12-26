import RawkoonKit
import SwiftUI

/// Formatted display helpers for ReleaseRow, split out to stay under the
/// file_length lint (500-line error) after the aligned-card redesign.
extension ReleaseRow {
    var episodeLabelText: String? {
        if release.isCompleteSeries == true {
            return String(localized: "Complete")
        }
        if let s = release.parsedStructure, let season = s.season {
            let seasonCode = String(format: "S%02d", season)
            if s.episodes.count == 1 {
                return "\(seasonCode)E\(String(format: "%02d", s.episodes[0]))"
            }
            if s.episodes.count > 1, let first = s.episodes.first, let last = s.episodes.last {
                return "\(seasonCode)E\(String(format: "%02d", first))–E\(String(format: "%02d", last))"
            }
            return String(localized: "Pack \(seasonCode)")
        }
        if release.isSeasonPack == true {
            return String(localized: "Season pack")
        }
        return nil
    }

    var qualityPrimaryText: String? {
        guard let q = release.parsedQuality else { return nil }
        var parts: [String] = []
        if let res = q.resolution {
            parts.append("\(res)p")
        }
        if let hdr = q.hdr, !hdr.isEmpty {
            parts.append(hdr == "Dolby Vision" ? "DV" : hdr)
        }
        return parts.isEmpty ? nil : parts.joined(separator: " ")
    }

    var qualitySecondaryText: String? {
        guard let q = release.parsedQuality else { return nil }
        var parts: [String] = []
        if let source = q.source, !source.isEmpty {
            parts.append(source)
        }
        if let codec = q.codec, !codec.isEmpty {
            parts.append(codec)
        }
        if let streaming = q.streaming, !streaming.isEmpty {
            parts.append(streaming)
        }
        if q.isProper == true {
            parts.append("PROPER")
        }
        if let edition = q.edition, !edition.isEmpty, edition != "Intégrale" {
            parts.append(edition)
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    var audioLanguageText: String? {
        if let flags = release.parsedQuality?.audioFlags, !flags.isEmpty {
            let upper = flags.map { $0.uppercased() }
            let hasMulti = upper.contains("MULTI")
            let order = ["VFF", "VFI", "VFQ", "VF2", "TRUEFRENCH", "VF", "FRENCH"]
            let variants = order.filter { v in
                upper.contains(v) && !(v == "TRUEFRENCH" && upper.contains("VFF"))
            }
            if !variants.isEmpty {
                let joined = variants.joined(separator: "/")
                return hasMulti ? "MULTi \(joined)" : joined
            }
            if hasMulti {
                return "MULTi"
            }
            if upper.contains("VOSTFR") {
                return "VOSTFR"
            }
            if upper.contains("VFSTFR") {
                return "VFSTFR"
            }
        }
        if let tag = languageTag?.label, !tag.isEmpty {
            return tag
        }
        if !release.languages.isEmpty {
            return release.languages.joined(separator: ", ")
        }
        return nil
    }

    var audioSpecText: String? {
        guard let q = release.parsedQuality else { return nil }
        let ch = q.audioChannels == "stereo" ? "2.0" : q.audioChannels
        let parts = [q.audio, ch].compactMap(\.self).filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " ")
    }

    var aliasTitle: String? {
        guard let clean = release.parsedStructure?.title.trimmingCharacters(in: .whitespacesAndNewlines),
              !clean.isEmpty,
              let query = searchQuery?.trimmingCharacters(in: .whitespacesAndNewlines),
              !query.isEmpty
        else { return nil }
        let normClean = normalizeForCompare(clean)
        let normQuery = normalizeForCompare(query)
        guard !normClean.isEmpty, !normQuery.isEmpty,
              normClean != normQuery,
              !normClean.contains(normQuery),
              !normQuery.contains(normClean)
        else { return nil }
        if let year = release.parsedStructure?.year {
            return "\(clean) (\(year))"
        }
        return clean
    }

    var headlineText: String? {
        if let aliasTitle {
            return aliasTitle
        }
        let parts = [episodeLabelText, qualityPrimaryText].compactMap(\.self)
        if !parts.isEmpty {
            return parts.joined(separator: " · ")
        }
        if let clean = release.parsedStructure?.title, !clean.isEmpty, clean != release.title {
            return clean
        }
        return nil
    }

    var sizeText: String? {
        guard let bytes = release.sizeBytes else { return nil }
        return ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
    }

    var sizeSubText: String {
        if release.freeleech == true {
            return String(localized: "Freeleech")
        }
        if let age = release.age {
            return String(localized: "\(age) days")
        }
        return String(localized: "Standard")
    }

    var seederColor: Color {
        (release.seeders ?? 0) > 0 ? Theme.seed : Theme.muted
    }

    var sharingSubText: String? {
        var parts: [String] = []
        if let indexer = release.indexer, !indexer.isEmpty {
            parts.append(indexer)
        }
        if let group = release.parsedQuality?.group, !group.isEmpty {
            parts.append(group)
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    func normalizeForCompare(_ value: String) -> String {
        value.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
            .unicodeScalars
            .map { CharacterSet.alphanumerics.contains($0) ? String($0) : " " }
            .joined()
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
    }
}
