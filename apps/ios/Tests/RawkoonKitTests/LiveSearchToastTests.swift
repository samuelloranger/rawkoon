@testable import RawkoonKit
import XCTest

final class LiveSearchToastTests: XCTestCase {
    private let epoch = Date(timeIntervalSince1970: 1_000_000)

    private func tracker(isShow: Bool = false) -> LiveSearchTracker {
        var tracker = LiveSearchTracker()
        tracker.start(mediaId: 7, title: "Title", isShow: isShow, now: epoch)
        return tracker
    }

    func testStartShowsSearching() {
        var tracker = LiveSearchTracker()
        let update = tracker.start(mediaId: 7, title: "Title", isShow: false, now: epoch)
        XCTAssertEqual(update.phase, .searching)
        XCTAssertEqual(update.title, "Title")
    }

    func testUntrackedResultIsIgnored() {
        var tracker = LiveSearchTracker()
        XCTAssertNil(tracker.apply(LiveSearchResult(mediaId: 7, outcome: .noMatch), now: epoch))
    }

    func testNoMatchOffersChooseRelease() {
        var tracker = tracker()
        let update = tracker.apply(LiveSearchResult(mediaId: 7, outcome: .noMatch), now: epoch)
        XCTAssertEqual(update?.phase, .noMatch)
        XCTAssertEqual(update?.phase.action, .chooseRelease)
        XCTAssertEqual(update?.phase.lifetime, 10)
    }

    func testGrabbedShortensTitleAndBuildsQuality() {
        var tracker = tracker()
        let result = LiveSearchResult(
            mediaId: 7, outcome: .grabbed, releaseTitle: "Some.Movie.2024.1080p.WEB-DL-GRP",
            resolution: 1080, source: "WEB-DL"
        )
        XCTAssertEqual(
            tracker.apply(result, now: epoch)?.phase, .grabbed(release: "Some Movie 2024", quality: "1080p WEB-DL")
        )
    }

    func testGrabbedWithoutReleaseIsPlain() {
        var tracker = tracker()
        XCTAssertEqual(
            tracker.apply(LiveSearchResult(mediaId: 7, outcome: .grabbed), now: epoch)?.phase,
            .grabbed(release: nil, quality: nil)
        )
    }

    func testHeldCarriesMinutesAndAllTargetKeys() {
        var tracker = tracker()
        let until = ISO8601DateFormatter().string(from: epoch.addingTimeInterval(29 * 60 + 10))
        let result = LiveSearchResult(
            mediaId: 7, outcome: .delayed, delayUntil: until, targetKeys: ["a", "b"]
        )
        let phase = tracker.apply(result, now: epoch)?.phase
        XCTAssertEqual(phase, .held(minutes: 30, targetKeys: ["a", "b"]))
        XCTAssertEqual(phase?.action, .grabNow(targetKeys: ["a", "b"]))
    }

    func testHeldWithoutKeysOffersNoAction() {
        XCTAssertEqual(LiveSearchPhase.held(minutes: 5, targetKeys: []).action, LiveSearchPhase.Action.none)
    }

    func testLowerRankAfterSettlingIsIgnored() {
        var tracker = tracker(isShow: true)
        XCTAssertNotNil(tracker.apply(LiveSearchResult(mediaId: 7, season: 1, outcome: .grabbed), now: epoch))
        XCTAssertNil(tracker.apply(LiveSearchResult(mediaId: 7, season: 2, outcome: .noMatch), now: epoch))
    }

    func testEqualRankDuplicateFromResponseAndStreamIsIgnored() {
        var tracker = tracker()
        let result = LiveSearchResult(mediaId: 7, outcome: .noMatch)
        XCTAssertNotNil(tracker.apply(result, now: epoch))
        XCTAssertNil(tracker.apply(result, now: epoch))
    }

    func testHigherRankUpgradesTheToast() {
        var tracker = tracker(isShow: true)
        XCTAssertNotNil(tracker.apply(LiveSearchResult(mediaId: 7, season: 1, outcome: .noMatch), now: epoch))
        XCTAssertEqual(
            tracker.apply(LiveSearchResult(mediaId: 7, season: 2, outcome: .grabbed), now: epoch)?.phase,
            .grabbed(release: nil, quality: nil)
        )
    }

    func testRestartAllowsANewSearchToSettleAgain() {
        var tracker = tracker()
        _ = tracker.apply(LiveSearchResult(mediaId: 7, outcome: .grabbed), now: epoch)
        tracker.start(mediaId: 7, title: "Title", isShow: false, now: epoch)
        XCTAssertNotNil(tracker.apply(LiveSearchResult(mediaId: 7, outcome: .noMatch), now: epoch))
    }

    func testNotReleasedKeepsTheDay() {
        var tracker = tracker()
        let result = LiveSearchResult(mediaId: 7, outcome: .notReleased, delayUntil: "2026-11-03T00:00:00.000Z")
        XCTAssertEqual(tracker.apply(result, now: epoch)?.phase, .notReleased(ymd: "2026-11-03"))
    }

    func testErrorCarriesReason() {
        var tracker = tracker()
        let update = tracker.apply(LiveSearchResult(mediaId: 7, outcome: .error, reason: "boom"), now: epoch)
        XCTAssertEqual(update?.phase, .failed(reason: "boom"))
    }

    func testStillSearchingOnlyWhileUnsettled() {
        var waiting = tracker()
        XCTAssertEqual(waiting.giveUpWaiting(mediaId: 7, now: epoch)?.phase, .stillSearching)
        var settled = tracker()
        _ = settled.apply(LiveSearchResult(mediaId: 7, outcome: .noMatch), now: epoch)
        XCTAssertNil(settled.giveUpWaiting(mediaId: 7, now: epoch))
    }

    func testResultStillLandsAfterStillSearching() {
        var tracker = tracker()
        _ = tracker.giveUpWaiting(mediaId: 7, now: epoch)
        XCTAssertNotNil(tracker.apply(LiveSearchResult(mediaId: 7, outcome: .error), now: epoch))
    }

    private func notice(
        season: Int? = nil, episode: Int? = nil, body: String = "Some.Movie.2024.1080p grabbed"
    ) -> GrabNotice {
        GrabNotice(mediaId: 7, season: season, episode: episode, body: body)
    }

    func testGrabNoticeSuppressedWhileSearching() {
        let tracker = tracker()
        XCTAssertTrue(tracker.suppressesGrabNotice(notice(episode: 3), now: epoch.addingTimeInterval(60)))
        XCTAssertFalse(tracker.suppressesGrabNotice(notice(), now: epoch.addingTimeInterval(121)))
        let other = GrabNotice(mediaId: 8, season: nil, episode: nil, body: "")
        XCTAssertFalse(tracker.suppressesGrabNotice(other, now: epoch))
    }

    func testOnlyTheSettledGrabIsSuppressedAfterwards() {
        var tracker = tracker()
        let result = LiveSearchResult(mediaId: 7, outcome: .grabbed, releaseTitle: "Some.Movie.2024.1080p.WEB-DL")
        _ = tracker.apply(result, now: epoch)
        let soon = epoch.addingTimeInterval(10)
        XCTAssertTrue(tracker.suppressesGrabNotice(notice(), now: soon))
        // A different release, an episode grab, another season, or a late notice all still show.
        XCTAssertFalse(tracker.suppressesGrabNotice(notice(body: "Other.Thing.2020 grabbed"), now: soon))
        XCTAssertFalse(tracker.suppressesGrabNotice(notice(episode: 2), now: soon))
        XCTAssertFalse(tracker.suppressesGrabNotice(notice(season: 2), now: soon))
        XCTAssertFalse(tracker.suppressesGrabNotice(notice(), now: epoch.addingTimeInterval(21)))
    }

    func testEverySeasonGrabbedIsSuppressedEvenWhenTheToastIsNotUpdated() {
        var tracker = tracker(isShow: true)
        let first = LiveSearchResult(mediaId: 7, season: 1, outcome: .grabbed, releaseTitle: "Show.S01")
        let second = LiveSearchResult(mediaId: 7, season: 2, outcome: .grabbed, releaseTitle: "Show.S02")
        _ = tracker.apply(first, now: epoch)
        XCTAssertNil(tracker.apply(second, now: epoch))
        XCTAssertTrue(tracker.suppressesGrabNotice(notice(season: 1, body: "Show.S01 x"), now: epoch))
        XCTAssertTrue(tracker.suppressesGrabNotice(notice(season: 2, body: "Show.S02 x"), now: epoch))
    }

    func testNothingIsSuppressedAfterAMissOrGivingUp() {
        var missed = tracker()
        _ = missed.apply(LiveSearchResult(mediaId: 7, outcome: .noMatch), now: epoch)
        XCTAssertFalse(missed.suppressesGrabNotice(notice(), now: epoch))
        var waiting = tracker()
        _ = waiting.giveUpWaiting(mediaId: 7, now: epoch)
        XCTAssertFalse(waiting.suppressesGrabNotice(notice(), now: epoch))
    }

    func testResultBeforeTrackingIsReplayedOnStart() {
        var tracker = LiveSearchTracker()
        XCTAssertNil(tracker.apply(LiveSearchResult(mediaId: 7, outcome: .noMatch), now: epoch))
        let update = tracker.start(mediaId: 7, title: "Title", isShow: false, now: epoch.addingTimeInterval(2))
        XCTAssertEqual(update.phase, .noMatch)
        XCTAssertNil(tracker.giveUpWaiting(mediaId: 7, now: epoch.addingTimeInterval(130)))
    }

    func testEarlyResultsReplayBestOutcomeAndOnlyOnce() {
        var tracker = LiveSearchTracker()
        _ = tracker.apply(LiveSearchResult(mediaId: 7, season: 1, outcome: .noMatch), now: epoch)
        _ = tracker.apply(LiveSearchResult(mediaId: 7, season: 2, outcome: .grabbed), now: epoch)
        XCTAssertEqual(
            tracker.start(mediaId: 7, title: "Title", isShow: true, now: epoch).phase,
            .grabbed(release: nil, quality: nil)
        )
        XCTAssertEqual(tracker.start(mediaId: 7, title: "Title", isShow: true, now: epoch).phase, .searching)
    }

    func testEarlyResultIsReplayedOnWatchToo() {
        var tracker = LiveSearchTracker()
        _ = tracker.apply(LiveSearchResult(mediaId: 7, outcome: .error), now: epoch)
        XCTAssertEqual(
            tracker.watch(mediaId: 7, title: "Title", isShow: false, now: epoch)?.phase, .failed(reason: nil)
        )
    }

    func testStaleEarlyResultIsDropped() {
        var tracker = LiveSearchTracker()
        _ = tracker.apply(LiveSearchResult(mediaId: 7, outcome: .noMatch), now: epoch)
        let update = tracker.start(mediaId: 7, title: "Title", isShow: false, now: epoch.addingTimeInterval(16))
        XCTAssertEqual(update.phase, .searching)
    }

    func testPruneDropsExpiredEntries() {
        var tracker = tracker()
        tracker.prune(now: epoch.addingTimeInterval(500))
        XCTAssertFalse(tracker.isTracking(7))
    }

    func testWatchTracksWithoutAToast() {
        var tracker = LiveSearchTracker()
        tracker.watch(mediaId: 7, title: "Title", isShow: false, now: epoch)
        XCTAssertEqual(tracker.apply(LiveSearchResult(mediaId: 7, outcome: .noMatch), now: epoch)?.phase, .noMatch)
    }

    func testSkippedPhasesAndActions() {
        XCTAssertEqual(LiveSearchTracker.phase(skipped: "setting_off", digitalReleaseDate: nil).action, .searchNow)
        XCTAssertEqual(LiveSearchTracker.phase(skipped: "not_monitored", digitalReleaseDate: nil).action, .none)
        XCTAssertEqual(
            LiveSearchTracker.phase(skipped: "not_released", digitalReleaseDate: "2026-11-03"),
            .skipped(.notReleased(ymd: "2026-11-03"))
        )
        XCTAssertEqual(LiveSearchTracker.phase(skipped: nil, digitalReleaseDate: nil), .added)
    }

    func testShortReleaseTitleTruncatesAndFallsBack() {
        XCTAssertEqual(LiveSearchTracker.shortReleaseTitle("1080p.Weird"), "1080p.Weird")
        // VOF/VOQ are language tags, not part of the title (web's shortener drops them too).
        XCTAssertEqual(
            LiveSearchTracker.shortReleaseTitle("Some.Film.VOF.1080p.BluRay-GRP"),
            "Some Film"
        )
        XCTAssertEqual(
            LiveSearchTracker.shortReleaseTitle("Un.Film.VOQ.2160p.WEB-DL-GRP"),
            "Un Film"
        )
        let long = String(repeating: "Word ", count: 20) + "1080p"
        XCTAssertTrue(LiveSearchTracker.shortReleaseTitle(long).hasSuffix("…"))
        XCTAssertLessThanOrEqual(LiveSearchTracker.shortReleaseTitle(long).count, 44)
    }
}
