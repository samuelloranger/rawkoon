import Foundation
@testable import Rawkoon
import Testing

@MainActor
struct ActivityPresentationTests {
    @Test func bookGrabIsWordedLikeAGrab() throws {
        let presentation = try presentation(type: "book_grab", extra: #","release_title":"Example.Book.M4B""#)

        #expect(presentation.symbol == "arrow.down.circle")
        #expect(presentation.description == "Grabbed Example.Book.M4B")
        #expect(presentation.typeLabel == "Book Grab")
    }

    @Test func pushSubscriptionRowsAreSentences() throws {
        let enabled = try presentation(type: "notification_welcome_sent")
        let disabled = try presentation(type: "notification_unsubscribed")

        #expect(enabled.symbol == "bell.badge")
        #expect(enabled.description == "Push notifications turned on")
        #expect(enabled.typeLabel == "Push Enabled")
        #expect(disabled.symbol == "bell.slash")
        #expect(disabled.description == "Push notifications turned off")
        #expect(disabled.typeLabel == "Push Disabled")
    }

    @Test func unknownTypeKeepsTheTitleizedRow() throws {
        let presentation = try presentation(type: "something_new")

        #expect(presentation.description == "Something New")
        #expect(presentation.typeLabel == "Something New")
    }

    private func presentation(type: String, extra: String = "") throws -> ActivityPresentation {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let json = #"{"type":"\#(type)"\#(extra)}"#
        return try ActivityPresentation.make(for: decoder.decode(ActivityRecord.self, from: Data(json.utf8)))
    }
}
