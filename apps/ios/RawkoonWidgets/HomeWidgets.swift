import SwiftUI
import UIKit
import WidgetKit

private enum WidgetPalette {
    static let surface = Color(red: 0x2C / 255, green: 0x2B / 255, blue: 0x27 / 255)
    static let well = Color(red: 0x14 / 255, green: 0x14 / 255, blue: 0x11 / 255)
    static let strong = Color(red: 0xF3 / 255, green: 0xEE / 255, blue: 0xE5 / 255)
    static let muted = Color(red: 0xB6 / 255, green: 0xAD / 255, blue: 0x9E / 255)
    static let apricot = Color(red: 0xE6 / 255, green: 0xD8 / 255, blue: 0xBF / 255)
    static let terracotta = Color(red: 0xBD / 255, green: 0xA5 / 255, blue: 0x86 / 255)
    static let seed = Color(red: 0xA8 / 255, green: 0xBB / 255, blue: 0xA0 / 255)
}

private struct HomeEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot
}

private struct HomeProvider: TimelineProvider {
    func placeholder(in _: Context) -> HomeEntry {
        HomeEntry(date: .now, snapshot: .empty)
    }

    func getSnapshot(in _: Context, completion: @escaping (HomeEntry) -> Void) {
        completion(HomeEntry(date: .now, snapshot: WidgetSnapshotStore.read()))
    }

    func getTimeline(in _: Context, completion: @escaping (Timeline<HomeEntry>) -> Void) {
        completion(Timeline(
            entries: [HomeEntry(date: .now, snapshot: WidgetSnapshotStore.read())],
            policy: .after(Date(timeIntervalSinceNow: 30 * 60))
        ))
    }
}

private struct WidgetHeading: View {
    let title: LocalizedStringKey
    @Environment(\.widgetFamily) private var family

    var body: some View {
        HStack {
            Text(title)
                .font(.scaled(11, weight: .semibold, relativeTo: .caption1))
                .foregroundStyle(WidgetPalette.apricot)
                .lineLimit(1)
                .minimumScaleFactor(0.85)
            // A small widget needs the width for its heading.
            if family != .systemSmall {
                Spacer(minLength: 2)
                Image(systemName: "play.circle.fill")
                    .font(.scaled(17))
                    .foregroundStyle(WidgetPalette.apricot)
                    .accessibilityHidden(true)
            }
        }
    }
}

private struct Artwork: View {
    let data: Data?

    var body: some View {
        // A 2:3 frame fitted to the space offered, so a poster never grows past the widget's height.
        Color.clear
            .aspectRatio(2 / 3, contentMode: .fit)
            .overlay {
                if let data, let image = UIImage(data: data) {
                    Image(uiImage: image).resizable().scaledToFill()
                } else {
                    LinearGradient(
                        colors: [WidgetPalette.terracotta, WidgetPalette.well],
                        startPoint: .topLeading, endPoint: .bottomTrailing
                    )
                    .overlay {
                        Image(systemName: "film")
                            .foregroundStyle(WidgetPalette.strong.opacity(0.55))
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 7))
            .overlay(alignment: .leading) { Rectangle().fill(.black.opacity(0.18)).frame(width: 4) }
    }
}

private struct ListeningWidgetView: View {
    let snapshot: WidgetSnapshot
    @Environment(\.widgetFamily) private var family

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            WidgetHeading(title: "Listening · 7 days")
            if let listening = snapshot.listening {
                Text(duration(listening.weekSeconds))
                    .font(.scaled(family == .systemSmall ? 32 : 38, weight: .semibold, design: .rounded, relativeTo: .title1))
                    .monospacedDigit()
                    .foregroundStyle(WidgetPalette.strong)
                    .minimumScaleFactor(0.7)
                    .lineLimit(1)
                    .padding(.top, family == .systemSmall ? 15 : 20)
                Text("This week")
                    .font(.caption2)
                    .foregroundStyle(WidgetPalette.muted)
                Spacer(minLength: 8)
                if family == .systemSmall {
                    HStack(spacing: 4) {
                        ForEach(Array(listening.days.suffix(7).enumerated()), id: \.offset) { _, seconds in
                            RoundedRectangle(cornerRadius: 4)
                                .fill(seconds > 0 ? WidgetPalette.apricot : WidgetPalette.well)
                                .frame(height: 23)
                        }
                    }
                } else {
                    let maxSeconds = max(listening.days.max() ?? 0, 1)
                    HStack(alignment: .bottom, spacing: 6) {
                        ForEach(Array(listening.days.suffix(7).enumerated()), id: \.offset) { _, seconds in
                            RoundedRectangle(cornerRadius: 4)
                                .fill(seconds > 0 ? WidgetPalette.apricot : WidgetPalette.well)
                                .frame(height: max(4, 44 * seconds / maxSeconds))
                                .frame(maxWidth: .infinity, alignment: .bottom)
                        }
                    }
                    .frame(height: 44, alignment: .bottom)
                    Text("Today: \(duration(listening.todaySeconds))")
                        .font(.caption2)
                        .foregroundStyle(WidgetPalette.muted)
                        .padding(.top, 6)
                }
            } else {
                empty("Open Rawkoon to load listening stats")
            }
        }
        .containerBackground(WidgetPalette.surface, for: .widget)
        .widgetURL(URL(string: "rawkoon://home"))
    }

    private func duration(_ seconds: Double) -> String {
        Duration.seconds(max(0, seconds)).formatted(.units(allowed: [.hours, .minutes], width: .narrow))
    }
}

/// A poster row sized so the last poster is cut by the widget's right edge, like the app's rails.
private struct PosterRail: View {
    let items: [WidgetMedia]
    /// How many posters span the widget, counting the partial one.
    let visible: CGFloat
    let spacing: CGFloat
    @Environment(\.widgetContentMargins) private var margins

    var body: some View {
        GeometryReader { proxy in
            let titleHeight: CGFloat = 16
            let reach = proxy.size.width + margins.trailing
            let byWidth = (reach - spacing * visible.rounded(.down)) / visible
            let width = max(1, min(byWidth, (proxy.size.height - titleHeight) * 2 / 3))
            HStack(alignment: .top, spacing: spacing) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, media in
                    VStack(alignment: .leading, spacing: 3) {
                        Artwork(data: media.artwork)
                            .frame(width: width, height: width * 3 / 2)
                        Text(media.title)
                            .font(.caption2)
                            .foregroundStyle(WidgetPalette.strong)
                            .lineLimit(1)
                            .frame(width: width, alignment: .leading)
                    }
                }
            }
        }
    }
}

private struct RecentWidgetView: View {
    let snapshot: WidgetSnapshot
    @Environment(\.widgetFamily) private var family

    var body: some View {
        VStack(alignment: .leading, spacing: family == .systemSmall ? 8 : 10) {
            WidgetHeading(title: "Recently added")
            if snapshot.recent.isEmpty {
                empty("Open Rawkoon to load new additions")
            } else if family == .systemSmall {
                PosterRail(items: Array(snapshot.recent.prefix(3)), visible: 2.5, spacing: 8)
            } else {
                PosterRail(items: Array(snapshot.recent.prefix(6)), visible: 4.2, spacing: 12)
            }
        }
        .containerBackground(WidgetPalette.surface, for: .widget)
        .widgetURL(URL(string: "rawkoon://home"))
    }
}

private struct WatchEntry: TimelineEntry {
    let date: Date
    let pick: WidgetWatchPick?
}

/// One entry per six-hour slot for the next day, so the pick changes without the app running.
private struct WatchProvider: TimelineProvider {
    func placeholder(in _: Context) -> WatchEntry {
        WatchEntry(date: .now, pick: nil)
    }

    func getSnapshot(in _: Context, completion: @escaping (WatchEntry) -> Void) {
        completion(WatchEntry(date: .now, pick: WidgetSnapshotStore.read().watchPick(at: .now)))
    }

    func getTimeline(in _: Context, completion: @escaping (Timeline<WatchEntry>) -> Void) {
        let snapshot = WidgetSnapshotStore.read()
        let slot = WidgetSnapshot.watchSlot
        let start = Date(timeIntervalSince1970: (Date.now.timeIntervalSince1970 / slot).rounded(.down) * slot)
        let entries = (0 ..< 4).map { index in
            let date = index == 0 ? Date.now : start.addingTimeInterval(Double(index) * slot)
            return WatchEntry(date: date, pick: snapshot.watchPick(at: date))
        }
        completion(Timeline(entries: entries, policy: .atEnd))
    }
}

private struct WatchWidgetView: View {
    let entry: WatchEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("What to watch")
                .font(.scaled(11, weight: .semibold, relativeTo: .caption1))
                .foregroundStyle(WidgetPalette.apricot)
                .shadow(color: .black.opacity(0.6), radius: 3)
            Spacer(minLength: 0)
            if let pick = entry.pick {
                Text(pick.media.title)
                    .font(.custom("BricolageGrotesque-SemiBold", size: family == .systemSmall ? 15 : 20, relativeTo: .headline))
                    .foregroundStyle(WidgetPalette.strong)
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
                Text(pick.media.detail)
                    .font(.caption2)
                    .foregroundStyle(WidgetPalette.strong.opacity(0.75))
            } else {
                Text("Open Rawkoon to pick something to watch")
                    .font(.caption)
                    .foregroundStyle(WidgetPalette.muted)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .containerBackground(for: .widget) {
            if let data = entry.pick?.media.artwork, let image = UIImage(data: data) {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
                    .overlay {
                        // Darkens the top for the heading and the bottom for the title.
                        LinearGradient(
                            stops: [
                                .init(color: .black.opacity(0.7), location: 0),
                                .init(color: .black.opacity(0.05), location: 0.4),
                                .init(color: .black.opacity(0.85), location: 1),
                            ],
                            startPoint: .top, endPoint: .bottom
                        )
                    }
            } else {
                WidgetPalette.surface
            }
        }
        .widgetURL(entry.pick?.url ?? URL(string: "rawkoon://home"))
    }
}

private struct SuggestionWidgetView: View {
    let snapshot: WidgetSnapshot
    @Environment(\.widgetFamily) private var family

    private var todaysSuggestion: WidgetSuggestion? {
        guard let day = snapshot.suggestionDay,
              Calendar.current.isDate(day, inSameDayAs: .now)
        else { return nil }
        return snapshot.suggestion
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            WidgetHeading(title: todaysSuggestion?.personalized == true ? "For you" : "Trending")
            if let suggestion = todaysSuggestion {
                if family == .systemSmall {
                    Artwork(data: suggestion.media.artwork).frame(maxWidth: 43, maxHeight: 64, alignment: .leading)
                    Text(suggestion.media.title)
                        .font(.custom("BricolageGrotesque-SemiBold", size: 12, relativeTo: .caption))
                        .foregroundStyle(WidgetPalette.strong)
                        .lineLimit(2)
                } else {
                    HStack(alignment: .top, spacing: 14) {
                        Artwork(data: suggestion.media.artwork).frame(maxWidth: 73)
                        VStack(alignment: .leading, spacing: 7) {
                            Text(suggestion.media.title)
                                .font(.custom("BricolageGrotesque-SemiBold", size: 17, relativeTo: .headline))
                                .foregroundStyle(WidgetPalette.strong)
                                .lineLimit(3)
                            Text(suggestion.media.detail)
                                .font(.caption)
                                .foregroundStyle(WidgetPalette.muted)
                            Spacer(minLength: 0)
                            Text("Discover")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(WidgetPalette.apricot)
                        }
                    }
                }
            } else {
                empty("Open Rawkoon to find a suggestion")
            }
        }
        .containerBackground(WidgetPalette.surface, for: .widget)
        .widgetURL(URL(string: "rawkoon://discover"))
    }
}

private func empty(_ message: LocalizedStringKey) -> some View {
    Spacer(minLength: 12)
        .overlay(alignment: .topLeading) {
            Text(message)
                .font(.caption)
                .foregroundStyle(WidgetPalette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
}

struct ListeningHomeWidget: Widget {
    let kind = "cloud.samlo.rawkoon.listening"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: HomeProvider()) { entry in
            ListeningWidgetView(snapshot: entry.snapshot)
        }
        .configurationDisplayName("Listening this week")
        .description("Your audiobook listening across seven days.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct RecentHomeWidget: Widget {
    let kind = "cloud.samlo.rawkoon.recent"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: HomeProvider()) { entry in
            RecentWidgetView(snapshot: entry.snapshot)
        }
        .configurationDisplayName("Recently added")
        .description("The latest additions to your library.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct SuggestionHomeWidget: Widget {
    let kind = "cloud.samlo.rawkoon.suggestion"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: HomeProvider()) { entry in
            SuggestionWidgetView(snapshot: entry.snapshot)
        }
        .configurationDisplayName("Suggestion of the day")
        .description("A title to discover in Rawkoon.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct WatchHomeWidget: Widget {
    let kind = "cloud.samlo.rawkoon.watch"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: WatchProvider()) { entry in
            WatchWidgetView(entry: entry)
        }
        .configurationDisplayName("What to watch")
        .description("A title from your library, changing every six hours.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

private extension Font {
    static func scaled(
        _ size: CGFloat,
        weight: UIFont.Weight = .regular,
        design: UIFontDescriptor.SystemDesign = .default,
        relativeTo textStyle: UIFont.TextStyle = .body
    ) -> Font {
        let base = UIFont.systemFont(ofSize: size, weight: weight)
        let descriptor = base.fontDescriptor.withDesign(design) ?? base.fontDescriptor
        return Font(UIFontMetrics(forTextStyle: textStyle).scaledFont(for: UIFont(descriptor: descriptor, size: size)))
    }
}
