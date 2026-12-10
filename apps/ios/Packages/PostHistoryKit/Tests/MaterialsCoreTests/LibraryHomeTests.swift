import XCTest
import PostHistoryAPI
@testable import MaterialsCore

/// الرئيسية مكتبة مرئية لكل الأدوار (ADR 0125): الصفوف، ومن يرى زرّ الإرسال، والتشغيل من اللمسة الأولى إلا للحسّاسة.
final class LibraryHomeTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Asia/Gaza")!
        return c
    }

    private func ago(hours: Double) -> Date { now.addingTimeInterval(-hours * 3_600) }

    func testRowsAreTheThreeShelvesThenTheGroupsEachOnce() {
        let urgent = galleryMaterial("قصف", types: [.breaking], priority: .urgent, created: ago(hours: 1))
        let photo = galleryMaterial("سوق", types: [.photos], created: ago(hours: 2))
        let report = galleryMaterial("تقرير", types: [.report], created: ago(hours: 3))
        let rows = LibraryHome.rows([report, photo, urgent], grouping: .type, kind: { _ in .video }, now: now, calendar: calendar)
        XCTAssertEqual(rows.map(\.id), ["shelf:latest", "shelf:breaking", "shelf:photoStories", "type:breaking", "type:photos", "type:report"])
        XCTAssertEqual(rows[0].materials.map(\.id), [urgent.id, photo.id, report.id])
        XCTAssertEqual(Set(rows.map(\.id)).count, rows.count, "row ids are unique, so «All» finds its row")
        XCTAssertEqual(LibraryHome.cardsPerRow, 2)
        XCTAssertEqual(LibraryHome.cardAspect, 0.8, accuracy: 0.0001, "4:5")
    }

    func testAnotherChipShowsTheGroupsAloneAndAnEmptyLibraryHasNoRows() {
        let urgent = galleryMaterial("قصف", priority: .urgent, created: ago(hours: 1))
        let calm = galleryMaterial("هدوء", created: ago(hours: 2))
        let rows = LibraryHome.rows([urgent, calm], grouping: .coverage, filter: GalleryFilter(quick: .urgent), kind: { _ in .video },
                                    now: now, calendar: calendar)
        XCTAssertEqual(rows.map(\.id), [MaterialGallery.groupId(urgent, .coverage)], "no shelves with another chip")
        XCTAssertTrue(LibraryHome.rows([], grouping: .coverage, kind: { _ in .video }, now: now, calendar: calendar).isEmpty)
    }

    func testAllOpensTheWholeRowByItsId() {
        let many = (0..<20).map { galleryMaterial("م\($0)", types: [.report], created: ago(hours: Double($0))) }
        let latest = LibraryHome.row(id: "shelf:latest", in: many, grouping: .type, kind: { _ in .video }, now: now, calendar: calendar)
        XCTAssertEqual(latest?.materials.count, MaterialGallery.latestCount)
        let group = LibraryHome.row(id: "type:report", in: many, grouping: .type, kind: { _ in .video }, now: now, calendar: calendar)
        XCTAssertEqual(group?.materials.count, 20, "the group's grid holds every loaded material")
        XCTAssertNil(LibraryHome.row(id: "type:aerial", in: many, grouping: .type, kind: { _ in .video }, now: now, calendar: calendar))
    }

    func testOnlyAReporterSeesTheSendButtonAndTheTitleSaysWhoseLibraryItIs() {
        XCTAssertEqual(LibraryHome.header(.reporter), LibraryHome.Header(showsSend: true, titleKey: "materials.title"))
        XCTAssertEqual(LibraryHome.header(SendAccess(roles: [.supervisor])), LibraryHome.Header(showsSend: false, titleKey: "library.title"))
        XCTAssertEqual(LibraryHome.header(SendAccess(roles: [.editorInChief, .reporter])).showsSend, true)
        XCTAssertEqual(LibraryHome.header(nil).showsSend, true, "before the roles are known, as AppModel.canSend")
    }

    func testATapPlaysAVideoAtOnceButNeverASensitiveOneNorOneWithNothingToPlay() {
        let video = galleryMaterial("فيديو", files: [mediaFile(.proxy, mime: "video/mp4", durationMs: 4_000)])
        let ready = PlaybackSourcePolicy.player(for: video, local: nil)
        XCTAssertNotEqual(ready, .unavailable)
        XCTAssertTrue(LibraryTap.autoplays(video, kind: .video, source: ready))

        let sensitive = galleryMaterial("حسّاسة", sensitive: true, files: [mediaFile(.proxy, mime: "video/mp4", durationMs: 4_000)])
        XCTAssertFalse(LibraryTap.autoplays(sensitive, kind: .video, source: PlaybackSourcePolicy.player(for: sensitive, local: nil)),
                       "a sensitive material stays under its cover until an explicit reveal")

        let processing = galleryMaterial("قيد المعالجة", files: [mediaFile(.original, .received, mime: "video/mp4")])
        XCTAssertEqual(PlaybackSourcePolicy.player(for: processing, local: nil), .unavailable)
        XCTAssertFalse(LibraryTap.autoplays(processing, kind: .video, source: .unavailable), "nothing to play yet: the details as today")

        let photo = galleryMaterial("صورة", types: [.photos], files: [mediaFile(.original, mime: "image/jpeg")])
        XCTAssertFalse(LibraryTap.autoplays(photo, kind: .photo, source: ready), "a photo shows at once in the details; nothing to play")
    }
}
