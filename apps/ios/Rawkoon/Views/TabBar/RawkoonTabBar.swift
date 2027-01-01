import RawkoonKit
import SwiftUI

/// The floating iPhone tab bar: icon-only slots, a grey pill behind the active
/// tab, the Activity unread badge and the avatar. Collapsed, only the active tab
/// remains and a tap expands it.
struct RawkoonTabBar: View {
    let tabs: [RootTab]
    @Binding var selection: RootTab
    let isCollapsed: Bool
    let unreadLabel: String?
    let initials: String?
    var avatarURL: URL?
    let onExpand: () -> Void
    /// A tap on the tab already shown; the container pops it to its root.
    var onReselect: (RootTab) -> Void = { _ in }
    var animateSelection: (RootTab) -> Bool = { _ in true }
    /// Narrowed by the container on small screens so slots stay 44pt wide.
    var horizontalPadding: CGFloat = 5

    var body: some View {
        HStack(spacing: 0) {
            // Every slot stays mounted: collapsing folds the others to zero width, so
            // the active one slides over instead of being swapped for a new copy.
            ForEach(tabs, id: \.self) { tab in
                let folded = isCollapsed && tab != selection
                slot(tab)
                    .frame(width: folded ? 0 : nil)
                    .opacity(folded ? 0 : 1)
                    .allowsHitTesting(!folded)
                    .accessibilityHidden(folded)
            }
        }
        // One pill drawn at the active slot's bounds, so a tab change moves and
        // resizes it rather than fading one out and another in.
        .backgroundPreferenceValue(ActiveSlotBounds.self) { anchor in
            GeometryReader { proxy in
                if let anchor {
                    let rect = proxy[anchor]
                    Capsule()
                        .fill(Theme.tabPill)
                        .frame(width: rect.width, height: rect.height)
                        .offset(x: rect.minX, y: rect.minY)
                }
            }
        }
        .padding(.vertical, 5)
        .padding(.horizontal, horizontalPadding)
        .clipShape(Capsule())
        .background(Capsule().fill(Theme.tabBar))
        .overlay(Capsule().strokeBorder(Color.white.opacity(0.07), lineWidth: 1))
        .shadow(color: .black.opacity(0.45), radius: 16, y: 8)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isTabBar)
    }

    private func slot(_ tab: RootTab) -> some View {
        let active = tab == selection
        return Button {
            if isCollapsed {
                onExpand()
            } else if active {
                onReselect(tab)
            } else {
                if animateSelection(tab) {
                    withRawkoonMotion(.spring(duration: 0.35, bounce: 0.2)) { selection = tab }
                } else {
                    selection = tab
                }
            }
        } label: {
            icon(tab, active: active)
                .frame(height: 44)
                .frame(maxWidth: isCollapsed ? 44 : .infinity)
                .frame(width: isCollapsed ? 44 : nil)
                .contentShape(Rectangle())
                .anchorPreference(key: ActiveSlotBounds.self, value: .bounds) { active ? $0 : nil }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(tab.title))
        .accessibilityShowsLargeContentViewer {
            Label(tab.title, systemImage: tab == .settings ? "gearshape" : tab.symbol)
        }
        .accessibilityValue(tab == .activity ? unreadValue : Text(verbatim: ""))
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityHint(isCollapsed ? Text("Shows all tabs") : Text(verbatim: ""))
    }

    private var unreadValue: Text {
        guard let unreadLabel else { return Text(verbatim: "") }
        return Text("\(unreadLabel) unread")
    }

    @ViewBuilder
    private func icon(_ tab: RootTab, active: Bool) -> some View {
        if tab == .settings {
            avatar
        } else {
            Image(systemName: active ? tab.selectedSymbol : tab.symbol)
                .contentTransition(.symbolEffect(.replace))
                // unslop-anything-ignore fixed-text-size
                .font(.system(size: 20, weight: .medium))
                .foregroundStyle(Theme.textStrong)
                .overlay(alignment: .topTrailing) {
                    // The slot outlives the badge, so it pops in and out; a count change rolls and pulses it.
                    ZStack {
                        if tab == .activity, let unreadLabel {
                            Text(verbatim: unreadLabel)
                                // unslop-anything-ignore fixed-text-size
                                .font(.system(size: 10, weight: .bold))
                                .foregroundStyle(.white)
                                .rawkoonNumeric(UnreadBadge.rollValue(unreadLabel))
                                .padding(.horizontal, 4)
                                .frame(minWidth: 16, minHeight: 16)
                                .background(Capsule().fill(Theme.badge))
                                .overlay(Capsule().strokeBorder(Theme.tabBar, lineWidth: 2))
                                .rawkoonCelebrate(trigger: unreadLabel, tint: Theme.badge, haptic: nil)
                                .offset(x: 9, y: -7)
                                .transition(.rawkoonPop)
                        }
                    }
                    .rawkoonMotion(RawkoonMotion.snappy, value: unreadLabel != nil)
                }
        }
    }

    private var avatar: some View {
        ZStack {
            Circle().fill(LinearGradient(colors: [Theme.apricot, Theme.terracotta],
                                         startPoint: .topLeading, endPoint: .bottomTrailing))
            if let initials {
                Text(verbatim: initials)
                    // unslop-anything-ignore fixed-text-size
                    .font(.system(size: 11, weight: .heavy))
                    .foregroundStyle(Theme.onAccent)
            } else {
                Image(systemName: "person.fill")
                    // unslop-anything-ignore fixed-text-size
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.onAccent)
            }
        }
        .frame(width: 30, height: 30)
        .avatarPhoto(avatarURL, size: 30)
        .overlay(alignment: .bottomTrailing) {
            Image(systemName: "line.3.horizontal")
                // unslop-anything-ignore fixed-text-size
                .font(.system(size: 7, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: 15, height: 15)
                .background(Circle().fill(Color(hex: 0x5A504A)))
                .overlay(Circle().strokeBorder(Theme.tabBar, lineWidth: 2))
                .offset(x: 5, y: 4)
        }
    }
}

/// The value the unread badge rolls on; "9+" rolls as 9.
nonisolated enum UnreadBadge {
    static func rollValue(_ label: String) -> Double {
        Double(String(label.prefix { $0.isNumber })) ?? 0
    }
}

private struct ActiveSlotBounds: PreferenceKey {
    static let defaultValue: Anchor<CGRect>? = nil

    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = value ?? nextValue()
    }
}
