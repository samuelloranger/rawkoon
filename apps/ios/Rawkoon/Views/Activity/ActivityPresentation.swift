import RawkoonKit
import SwiftUI

/// How one activity record is shown in the History lane: an SF Symbol, a
/// humanized sentence, a relative time, and display labels + a pill tint for
/// its service and type.
///
/// Swift port of `apps/web/src/pages/activity/_component/activityPresentation.ts`,
/// narrowed to the types in `ActivityKind`, with a titleized fallback for
/// anything else. Tints never use apricot — that lamp is reserved for the
/// primary action (One Lamp).
struct ActivityPresentation {
    let symbol: String
    let description: String
    let time: String
    let type: String
    let typeLabel: String
    let service: String
    let serviceLabel: String
    let tint: Color

    static func make(for record: ActivityRecord) -> ActivityPresentation {
        let type = record.type ?? "task_completed"
        let service = normalizedService(record)
        let time = relativeTime(record.completedAt)

        let symbol: String
        let description: String
        let tint: Color

        switch ActivityKind(rawValue: type) {
        case .appUpdated:
            symbol = "arrow.triangle.2.circlepath"
            if let from = record.fromVersion, let to = record.toVersion,
               !from.isEmpty, !to.isEmpty
            {
                description = "Updated from \(from) to \(to)"
            } else {
                description = "App updated"
            }
            tint = Theme.seed

        case .adminTriggeredJob:
            symbol = "wrench.and.screwdriver"
            description = "Ran \(record.jobName ?? "a job")"
            tint = Theme.importing

        case .cronJobSkipped:
            symbol = "forward.end"
            let job = record.jobName ?? "a job"
            let reason = record.reason ?? "no reason given"
            description = "Skipped \(job): \(reason)"
            tint = Theme.muted

        case .integrationUpdated:
            symbol = "powerplug"
            description = "Updated \(record.integrationType ?? "an integration") integration"
            tint = Theme.importing

        case .cronJobEnded:
            if record.success == false {
                symbol = "xmark.circle"
                description = "\(record.jobName ?? "A job") failed"
                tint = Theme.terracotta
            } else {
                symbol = "checkmark.circle"
                let job = record.jobName ?? "a job"
                if let ms = record.durationMs {
                    let seconds = max(0, Int((Double(ms) / 1000).rounded()))
                    description = "\(job) finished in \(seconds)s"
                } else {
                    description = "\(job) finished"
                }
                tint = Theme.seed
            }

        case .mediaGrab, .bookGrab:
            symbol = "arrow.down.circle"
            let title = record.releaseTitle ?? String(localized: "a release")
            if record.grabSource == "rss", record.aiPicked == true {
                description = String(localized: "AI grabbed \(title) from RSS")
            } else {
                description = String(localized: "Grabbed \(title)")
            }
            tint = Theme.importing

        case .mediaDeleted, .bookDeleted:
            symbol = "trash"
            var title = record.title ?? "a title"
            if let year = record.year {
                title += " (\(year))"
            }
            description = "Removed \(title) from the library"
            tint = Theme.terracotta

        case .pushEnabled:
            symbol = "bell.badge"
            description = String(localized: "Push notifications turned on")
            tint = Theme.seed

        case .pushDisabled:
            symbol = "bell.slash"
            description = String(localized: "Push notifications turned off")
            tint = Theme.muted

        case nil:
            symbol = "checkmark.circle"
            description = record.message ?? record.releaseTitle ?? titleize(type)
            tint = Theme.muted
        }

        return ActivityPresentation(
            symbol: symbol,
            description: description,
            time: time,
            type: type,
            typeLabel: typeLabel(for: type),
            service: service,
            serviceLabel: serviceLabel(for: service),
            tint: tint
        )
    }

    // MARK: Labels (also used by the History filter chips)

    static func typeLabel(for type: String) -> String {
        switch ActivityKind(rawValue: type) {
        case .mediaGrab: "Media Grab"
        case .bookGrab: String(localized: "Book Grab")
        case .mediaDeleted: "Media Deleted"
        case .bookDeleted: "Book Deleted"
        case .appUpdated: "App Updated"
        case .cronJobEnded: "Scheduled Job"
        case .cronJobSkipped: "Job Skipped"
        case .integrationUpdated: "Integration"
        case .adminTriggeredJob: "Manual Job"
        case .pushEnabled: String(localized: "Push Enabled")
        case .pushDisabled: String(localized: "Push Disabled")
        case nil: titleize(type)
        }
    }

    static func serviceLabel(for service: String) -> String {
        switch service.trimmingCharacters(in: .whitespaces).lowercased() {
        case "tmdb": "TMDB"
        case "jellyfin": "Jellyfin"
        case "qbittorrent": "qBittorrent"
        case "prowlarr": "Prowlarr"
        case "library": "Library"
        case "system": "System"
        case "admin": "Admin"
        default: titleize(service)
        }
    }

    // MARK: Helpers

    private static func normalizedService(_ record: ActivityRecord) -> String {
        if let raw = record.service?.trimmingCharacters(in: .whitespaces), !raw.isEmpty {
            return raw.lowercased()
        }
        return "system"
    }

    private static func titleize(_ value: String) -> String {
        value
            .split(whereSeparator: { $0 == "_" || $0 == "-" })
            .map { $0.prefix(1).uppercased() + $0.dropFirst() }
            .joined(separator: " ")
    }

    /// Parses the server's ISO-8601 timestamp (with or without fractional
    /// seconds) into an abbreviated relative string; empty when absent/unparsed.
    static func relativeTime(
        _ isoString: String?,
        style: RelativeDateTimeFormatter.UnitsStyle = .abbreviated
    ) -> String {
        guard let isoString else { return "" }
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        guard let date = withFraction.date(from: isoString) ?? plain.date(from: isoString) else {
            return ""
        }
        let relative = RelativeDateTimeFormatter()
        relative.unitsStyle = style
        return relative.localizedString(for: date, relativeTo: Date())
    }
}
