@testable import RawkoonKit
import XCTest

final class ActivityKindTests: XCTestCase {
    /// Mirrors the types `logActivity` is called with in apps/api.
    func testEveryServerLoggedTypeHasAKind() {
        let logged = [
            "admin_triggered_job", "app_updated", "book_deleted", "book_grab", "cron_job_ended",
            "integration_updated", "media_deleted", "media_grab", "notification_unsubscribed",
            "notification_welcome_sent",
        ]
        for type in logged {
            XCTAssertNotNil(ActivityKind(rawValue: type), type)
        }
    }
}
