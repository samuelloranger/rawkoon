import Foundation
import RawkoonKit
import UIKit
import UserNotifications

extension AppModel {
    /// Passthroughs to `liveUpdates`, preserving AppModel's prior public surface.
    /// All are read-only here; the coordinator owns every write.
    var libraryChangeToken: Int {
        liveUpdates.libraryChangeToken
    }

    var bookChangeToken: Int {
        liveUpdates.bookChangeToken
    }

    var notificationChangeToken: Int {
        liveUpdates.notificationChangeToken
    }

    var downloadProgress: [Int: [Int: LiveDownload]] {
        liveUpdates.downloadProgress
    }

    var recentArrivals: [LandedArrival] {
        liveUpdates.recentArrivals
    }

    var unreadNotificationCount: Int {
        liveUpdates.unreadNotificationCount
    }

    /// The Activity tab's badge: unread inbox items, plus pending requests for admins.
    var activityBadgeCount: Int {
        NotificationBadge.activityCount(unread: unreadNotificationCount, pendingRequests: libraryStore.pendingRequestCount, isAdmin: isAdmin)
    }

    /// Best-effort refresh of the admin's pending-request count from the requests list.
    func refreshPendingRequestCount() async {
        guard isAdmin else {
            libraryStore.pendingRequestCount = 0
            return
        }
        // Offline keeps the last known count rather than blanking the badge.
        guard !isOffline, let client = api() else { return }
        if let response = try? await client.requestsList() {
            libraryStore.pendingRequestCount = response.requests.count { $0.status == "pending" }
        }
    }

    var bannerNotification: StreamNotificationDTO? {
        liveUpdates.bannerNotification
    }

    var libraryStreamStatus: SSEStreamStatus {
        liveUpdates.libraryStreamStatus
    }

    var notificationStreamStatus: SSEStreamStatus {
        liveUpdates.notificationStreamStatus
    }

    var sseDebugLog: [SSEDebugLogEntry] {
        liveUpdates.sseDebugLog
    }

    /// Forces both SSE connections closed and immediately reopens them — see
    /// `LiveUpdatesCoordinator.forceReconnect`.
    func forceReconnectSSE() {
        liveUpdates.forceReconnect()
    }

    // MARK: Live updates (spec §T2/T4)

    /// Starts the library-events and notification SSE consumers — see
    /// `LiveUpdatesCoordinator.start`. Call when the app becomes active while
    /// signed in (see `RawkoonApp`'s `scenePhase` handling).
    func startLiveStreams() {
        liveUpdates.start()
    }

    /// Stops both live streams. Call on background/logout.
    func stopLiveStreams() {
        liveUpdates.stop()
    }

    /// Dismisses the in-app notification banner early (e.g. on tap).
    func dismissBanner() {
        liveUpdates.dismissBanner()
    }

    func holdBanner() {
        liveUpdates.holdBanner()
    }

    func releaseBanner() {
        liveUpdates.releaseBanner()
    }

    /// Resolves a notification's `url` to a native destination and pushes it.
    func navigate(toNotificationUrl url: String?) {
        liveUpdates.navigate(toNotificationUrl: url)
    }

    /// Best-effort unread-count refresh — called after sign-in and whenever
    /// `NotificationsListView` changes read state server-side.
    func refreshUnreadNotificationCount() async {
        await liveUpdates.refreshUnreadCount()
    }

    /// Whether iOS currently lets Rawkoon post notifications.
    var canPush: Bool {
        switch pushAuthorization {
        case .authorized, .provisional, .ephemeral: true
        default: false
        }
    }

    /// Re-reads what iOS decided and re-registers the device when it is allowed.
    /// The permission only changes outside the app, so this runs on launch, on
    /// sign-in, on every activation and when the permission row appears; a
    /// repeated registration is an idempotent upsert that keeps the device's
    /// app version current.
    func refreshPushAuthorization() {
        Task {
            let status = await readPushAuthorization()
            recordPushAuthorization(status)
            if canPush {
                UIApplication.shared.registerForRemoteNotifications()
            }
        }
    }

    /// The permission iOS holds, read without prompting.
    private func readPushAuthorization() async -> UNAuthorizationStatus {
        let center = UNUserNotificationCenter.current()
        return await center.notificationSettings().authorizationStatus
    }

    /// Ask for notification permission, then register for remote notifications.
    /// Safe to call repeatedly — the system won't re-prompt once decided.
    func requestPushAuthorization() {
        #if DEBUG
            // Skip the permission prompt when screenshotting an offline debug
            // screen — the dialog would cover the view under review.
            if let screen = DebugScreen.requested, DebugScreen.isOffline(screen) {
                return
            }
            if ProcessInfo.processInfo.environment["RAWKOON_SCREENSHOT"] == "1" {
                return
            }
        #endif
        Task {
            let center = UNUserNotificationCenter.current()
            let granted = await (try? center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
            if granted {
                recordPushAuthorization(.authorized)
                UIApplication.shared.registerForRemoteNotifications()
            } else {
                // A decline confirms .denied, but a provisional user can answer false and still push.
                let status = await readPushAuthorization()
                recordPushAuthorization(status)
            }
        }
    }
}
