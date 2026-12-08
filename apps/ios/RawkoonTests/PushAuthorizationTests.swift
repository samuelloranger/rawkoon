@testable import Rawkoon
import Testing
import UserNotifications

@MainActor
struct PushAuthorizationTests {
    @Test func blockedAndUndecidedCannotPush() {
        let model = AppModel()

        model.recordPushAuthorization(.notDetermined)
        #expect(!model.canPush)

        model.recordPushAuthorization(.denied)
        #expect(!model.canPush)
    }

    @Test func allowedStatesCanPush() {
        let model = AppModel()

        for status: UNAuthorizationStatus in [.authorized, .provisional, .ephemeral] {
            model.recordPushAuthorization(status)
            #expect(model.canPush)
        }
    }
}
