import RawkoonKit
import SwiftUI

enum ReleaseRowHint: Equatable, Sendable {
    case smallest
    case mostSeeders
}

struct ReleaseRow: View {
    @Environment(\.openURL) private var openURL
    @Environment(AppModel.self) private var model

    let release: ReleaseItem
    let isGrabbing: Bool
    let isGrabbed: Bool
    let alreadyGrabbed: Bool
    let isBlocking: Bool
    let isBlocked: Bool
    let isAiPick: Bool
    let onGrab: () async -> Void
    let onBlock: () async -> Void
    var languageTag: ReleaseSheetLogic.LanguageTag?
    /// Pinned as what an automatic search would grab; `bestReasons` says why in plain words.
    var isBest = false
    var bestReasons: String?
    /// Optional search query used to surface alias titles (e.g. English name differing from query).
    var searchQuery: String?
    /// Quiet comparison hint computed across the visible list.
    var hintKind: ReleaseRowHint?
    /// A download is running: the action replaces it, after an inline confirmation.
    var replaceMode = false
    var isConfirmingReplace = false
    var onAskReplace: () -> Void = {}
    var onCancelReplace: () -> Void = {}

    private var isRejected: Bool {
        release.rejected == true
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            headerRow

            specGrid

            rawTitleView

            if isRejected, languageTag?.kind != .fallback {
                rejectionReasons
            }

            if !isRejected, let breakdown = release.scoreBreakdown {
                ScoreBreakdownPanel(breakdown: breakdown)
            }

            actionsRow
        }
        .padding(14)
        .background(Theme.raised, in: RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(cardBorder, lineWidth: 1)
        )
        // The row's own states come from the sheet unanimated, so the row animates them itself.
        .rawkoonMotion(RawkoonMotion.snappy, value: [isAiPick, isBlocking, isBlocked, isGrabbing, isGrabbed])
        // `isGrabbed` turns true only after the server confirms the grab; the sheet plays the haptic.
        .rawkoonCelebrate(trigger: isGrabbed, ring: .roundedRect(cornerRadius: 14), haptic: nil, when: { !$0 && $1 })
    }

    private var cardBorder: Color {
        if isBest {
            return Theme.apricot.opacity(0.45)
        }
        if isRejected, languageTag?.kind != .fallback {
            return Theme.terracotta.opacity(0.4)
        }
        if isAiPick {
            return Theme.apricot.opacity(0.4)
        }
        return Theme.border.opacity(0.75)
    }

    // MARK: - Header

    private var headerRow: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                if isBest {
                    Label("Best match", systemImage: "trophy.fill")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.apricot)
                    if let bestReasons, !bestReasons.isEmpty {
                        Text(bestReasons)
                            .font(.caption)
                            .foregroundStyle(Theme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                } else if let headlineText {
                    Text(verbatim: headlineText)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.textStrong)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            statusBadge
        }
    }

    @ViewBuilder
    private var statusBadge: some View {
        if isAiPick, !isBest {
            badgePill(text: "AI Pick", fg: Theme.apricot, bg: Theme.apricot.opacity(0.14), systemImage: "sparkles")
        } else if !isBest, let hintKind {
            switch hintKind {
            case .smallest:
                badgePill(text: "Lightest", fg: Theme.seed, bg: Theme.seed.opacity(0.15))
            case .mostSeeders:
                badgePill(text: "Most seeded", fg: Theme.seed, bg: Theme.seed.opacity(0.15))
            }
        } else if !isBest, languageTag?.kind == .fallback {
            badgePill(text: "Other version", fg: Theme.apricotSoft, bg: Theme.apricot.opacity(0.12))
        }
    }

    private func badgePill(text: LocalizedStringKey, fg: Color, bg: Color, systemImage: String? = nil) -> some View {
        HStack(spacing: 4) {
            if let systemImage {
                Image(systemName: systemImage)
                    .font(.system(size: 9, weight: .semibold))
            }
            Text(text)
                .font(.caption2.weight(.semibold))
                .lineLimit(1)
        }
        .foregroundStyle(fg)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .background(bg, in: RoundedRectangle(cornerRadius: 6))
        .fixedSize()
    }

    // MARK: - Aligned 2×2 comparison grid

    private var specGrid: some View {
        VStack(alignment: .leading, spacing: 10) {
            hairlineDivider

            HStack(alignment: .top, spacing: 14) {
                gridCell(
                    label: "Quality",
                    value: qualityPrimaryText ?? "—",
                    sub: qualitySecondaryText
                )
                gridCell(
                    label: "Audio",
                    value: audioLanguageText ?? "—",
                    sub: audioSpecText ?? "—"
                )
            }

            HStack(alignment: .top, spacing: 14) {
                gridCell(
                    label: "Size",
                    value: sizeText ?? "—",
                    sub: sizeSubText,
                    subColor: release.freeleech == true ? Theme.seed : Theme.muted
                )
                sharingCell
            }

            hairlineDivider
        }
    }

    private var hairlineDivider: some View {
        Rectangle()
            .fill(Theme.border.opacity(0.55))
            .frame(height: 1)
    }

    private func gridCell(
        label: LocalizedStringKey,
        value: String,
        sub: String?,
        valueColor: Color = Theme.textStrong,
        subColor: Color = Theme.muted
    ) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(label)
                .font(.caption2)
                .foregroundStyle(Theme.muted)
            Text(verbatim: value)
                .font(.footnote.weight(.semibold).monospacedDigit())
                .foregroundStyle(valueColor)
                .lineLimit(1)
                .truncationMode(.tail)
            if let sub, !sub.isEmpty {
                Text(verbatim: sub)
                    .font(.caption2)
                    .foregroundStyle(subColor)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var sharingCell: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text("Sharing")
                .font(.caption2)
                .foregroundStyle(Theme.muted)
            HStack(spacing: 3) {
                Image(systemName: "arrow.up")
                    .font(.system(size: 9, weight: .bold))
                Text(verbatim: release.seeders.map(String.init) ?? "-")
                    .font(.footnote.weight(.semibold).monospacedDigit())
                if let leechers = release.leechers {
                    Text(verbatim: "/\(leechers)")
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(Theme.muted)
                }
            }
            .foregroundStyle(seederColor)
            .lineLimit(1)
            Text(verbatim: sharingSubText ?? "—")
                .font(.caption2)
                .foregroundStyle(Theme.muted)
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - Full raw title (never truncated)

    @ViewBuilder
    private var rawTitleView: some View {
        if let infoURL = release.infoURL, let url = URL(string: infoURL) {
            Button {
                openURL(url)
            } label: {
                rawTitleText(withExternalIcon: true)
            }
            .buttonStyle(.plain)
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            rawTitleText(withExternalIcon: false)
        }
    }

    private func rawTitleText(withExternalIcon: Bool) -> some View {
        HStack(alignment: .bottom, spacing: 4) {
            Text(verbatim: release.title)
                .font(.system(size: 10.5, design: .monospaced))
                .foregroundStyle(Theme.faint)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
            if withExternalIcon {
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(Theme.muted.opacity(0.75))
                    .padding(.bottom, 1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - Rejection reasons

    private var rejectionReasons: some View {
        VStack(alignment: .leading, spacing: 2) {
            let codes = release.qualityRejectionReasons ?? []
            if codes.isEmpty {
                if let reason = release.rejectionReason, !reason.isEmpty {
                    Text(reason)
                        .font(.caption2)
                        .foregroundStyle(Theme.terracotta)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else {
                ForEach(codes, id: \.self) { code in
                    Text(ReleaseScoringLabels.rejectionLabel(code))
                        .font(.caption2)
                        .foregroundStyle(Theme.terracotta)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    // MARK: - Actions

    @ViewBuilder
    private var actionsRow: some View {
        if isConfirmingReplace {
            replaceConfirmRow
        } else {
            standardActionsRow
        }
    }

    /// Inline, not an alert: alerts on a sheet pushed over a zoom destination can stay hidden.
    private var replaceConfirmRow: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Stops the running download and its partial data, then grabs this release.")
                .font(.caption)
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 10) {
                Button("Keep current") { onCancelReplace() }
                    .buttonStyle(.bordered)
                    .tint(Theme.muted)
                    .controlSize(.small)
                    .frame(minHeight: 44)
                Spacer(minLength: 8)
                Button {
                    Task { await onGrab() }
                } label: {
                    Text("Replace download")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Theme.onAccent)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 38)
                        .background(Theme.apricot, in: Capsule())
                }
                .requiresConnection(model.isOffline)
            }
        }
        .transition(.rawkoonSwap)
    }

    private var standardActionsRow: some View {
        HStack(spacing: 10) {
            ZStack(alignment: .leading) {
                blockButton
            }
            Spacer(minLength: 8)
            ZStack(alignment: .trailing) {
                grabButton
            }
        }
    }

    @ViewBuilder
    private var grabButton: some View {
        if isGrabbed {
            Label("Grabbed", systemImage: "checkmark.circle.fill")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.seed)
                .frame(minHeight: 44)
                .transition(.rawkoonSwap)
        } else if isGrabbing {
            ProgressView()
                .tint(Theme.apricot)
                .frame(width: 20, height: 20)
                .frame(minHeight: 44)
                .transition(.rawkoonSwap)
        } else {
            Button {
                if replaceMode {
                    onAskReplace()
                } else {
                    Task { await onGrab() }
                }
            } label: {
                Group {
                    if replaceMode {
                        Label("Replace", systemImage: "arrow.triangle.swap")
                            .labelStyle(.titleOnly)
                    } else if alreadyGrabbed {
                        Label("Re-grab", systemImage: "arrow.triangle.2.circlepath")
                            .labelStyle(.titleAndIcon)
                    } else {
                        Label("Grab", systemImage: "arrow.down.circle")
                            .labelStyle(.titleOnly)
                    }
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(isBest ? Theme.onAccent : Theme.textStrong)
                .padding(.horizontal, 15)
                .frame(minHeight: 36)
                .background(isBest ? Theme.apricot : Theme.inset, in: Capsule())
                .overlay(
                    Capsule().strokeBorder(isBest ? Color.clear : Theme.borderStrong, lineWidth: 1)
                )
            }
            .buttonStyle(.plain)
            .frame(minHeight: 44)
            .requiresConnection(model.isOffline)
            .transition(.rawkoonSwap)
        }
    }

    @ViewBuilder
    private var blockButton: some View {
        if isBlocked {
            Label("Blocked", systemImage: "xmark.octagon.fill")
                .font(.caption.weight(.medium))
                .foregroundStyle(Theme.muted)
                .lineLimit(1)
                .frame(minHeight: 44)
                .transition(.rawkoonSwap)
        } else if isBlocking {
            ProgressView()
                .tint(Theme.terracotta)
                .frame(width: 20, height: 20)
                .frame(minHeight: 44)
                .transition(.rawkoonSwap)
        } else {
            Button {
                Task { await onBlock() }
            } label: {
                Label("Block", systemImage: "nosign")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(Theme.muted)
                    .lineLimit(1)
            }
            .buttonStyle(.plain)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
            .requiresConnection(model.isOffline)
            .transition(.rawkoonSwap)
        }
    }

    // MARK: - Formatted display helpers

    private var episodeLabelText: String? {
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

    private var qualityPrimaryText: String? {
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

    private var qualitySecondaryText: String? {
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

    private var audioLanguageText: String? {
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
            if hasMulti { return "MULTi" }
            if upper.contains("VOSTFR") { return "VOSTFR" }
            if upper.contains("VFSTFR") { return "VFSTFR" }
        }
        if let tag = languageTag?.label, !tag.isEmpty {
            return tag
        }
        if !release.languages.isEmpty {
            return release.languages.joined(separator: ", ")
        }
        return nil
    }

    private var audioSpecText: String? {
        guard let q = release.parsedQuality else { return nil }
        let ch = q.audioChannels == "stereo" ? "2.0" : q.audioChannels
        let parts = [q.audio, ch].compactMap(\.self).filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " ")
    }

    private var aliasTitle: String? {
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

    private var headlineText: String? {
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

    private var sizeText: String? {
        guard let bytes = release.sizeBytes else { return nil }
        return ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
    }

    private var sizeSubText: String {
        if release.freeleech == true {
            return String(localized: "Freeleech")
        }
        if let age = release.age {
            return String(localized: "\(age) days")
        }
        return String(localized: "Standard")
    }

    private var seederColor: Color {
        (release.seeders ?? 0) > 0 ? Theme.seed : Theme.muted
    }

    private var sharingSubText: String? {
        var parts: [String] = []
        if let indexer = release.indexer, !indexer.isEmpty {
            parts.append(indexer)
        }
        if let group = release.parsedQuality?.group, !group.isEmpty {
            parts.append(group)
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func normalizeForCompare(_ value: String) -> String {
        value.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
            .unicodeScalars
            .map { CharacterSet.alphanumerics.contains($0) ? String($0) : " " }
            .joined()
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
    }
}
