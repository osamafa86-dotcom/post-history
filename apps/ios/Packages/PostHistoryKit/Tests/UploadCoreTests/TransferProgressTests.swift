import XCTest
@testable import UploadCore

final class TransferProgressTests: XCTestCase {
    /// الزمن المتبقي (ADR 0009، تعديل 2026-12-10 (ب)): لا شيء قبل نحو 5 ثوانٍ من الإرسال.
    func testNoEstimateBeforeFiveSecondsOfSending() {
        var e = TransferRateEstimator()
        let t0 = Date(timeIntervalSince1970: 1_000)
        for i in 0...4 { e.record(offset: Int64(i) * 1_000, at: t0.addingTimeInterval(Double(i))) }
        XCTAssertNil(e.bytesPerSecond, "four seconds of samples are not enough")
        XCTAssertNil(e.remaining(sizeBytes: 100_000, offset: 4_000))
        e.record(offset: 5_000, at: t0.addingTimeInterval(5))
        XCTAssertEqual(e.bytesPerSecond ?? 0, 1_000, accuracy: 0.001)
        XCTAssertEqual(e.secondsRemaining(sizeBytes: 100_000, offset: 5_000) ?? 0, 95, accuracy: 0.001)
        XCTAssertEqual(e.remaining(sizeBytes: 100_000, offset: 5_000), .minutes(2))
    }

    /// متوسط متحرك على نحو 15 ثانية: دفعة سريعة واحدة لا تقلب التقدير، والعيّنات القديمة تخرج من النافذة.
    func testTheRateIsAMovingAverageOverTheLastFifteenSeconds() {
        var e = TransferRateEstimator()
        let t0 = Date(timeIntervalSince1970: 1_000)
        for i in 0...20 { e.record(offset: Int64(i) * 1_000, at: t0.addingTimeInterval(Double(i))) }
        XCTAssertEqual(e.bytesPerSecond ?? 0, 1_000, accuracy: 0.001)
        // ثانية واحدة بعشرة أضعاف السرعة.
        e.record(offset: 30_000, at: t0.addingTimeInterval(21))
        let smoothed = e.bytesPerSecond ?? 0
        XCTAssertGreaterThan(smoothed, 1_000)
        XCTAssertLessThan(smoothed, 2_000, "one fast second moves the estimate a little, not to 10 000 B/s")
        // ثم 15 ثانية بالسرعة الجديدة: البطيء خرج من النافذة.
        for i in 22...37 { e.record(offset: 30_000 + Int64(i - 21) * 10_000, at: t0.addingTimeInterval(Double(i))) }
        XCTAssertEqual(e.bytesPerSecond ?? 0, 10_000, accuracy: 0.001)
    }

    /// على شبكة بطيئة تتباعد العيّنات (خطوة 0.5% من الملف): آخر عيّنة قبل النافذة بدايةٌ لها، فيبقى تقدير.
    func testSparseSamplesOnASlowLinkStillGiveARate() {
        var e = TransferRateEstimator()
        let t0 = Date(timeIntervalSince1970: 1_000)
        e.record(offset: 0, at: t0)
        e.record(offset: 5_000_000, at: t0.addingTimeInterval(40))
        e.record(offset: 10_000_000, at: t0.addingTimeInterval(80))
        XCTAssertEqual(e.bytesPerSecond ?? 0, 125_000, accuracy: 0.001)
    }

    func testResumeFromALowerOffsetRestartsTheEstimate() {
        var e = TransferRateEstimator()
        let t0 = Date(timeIntervalSince1970: 0)
        for i in 0...6 { e.record(offset: Int64(i) * 500, at: t0.addingTimeInterval(Double(i))) }
        XCTAssertNotNil(e.bytesPerSecond)
        e.record(offset: 400, at: t0.addingTimeInterval(7))
        XCTAssertNil(e.bytesPerSecond, "a part that failed falls back, and the estimate starts over")
    }

    func testNoProgressMeansNoEstimate() {
        var e = TransferRateEstimator()
        let t0 = Date(timeIntervalSince1970: 0)
        for i in 0..<8 { e.record(offset: 700, at: t0.addingTimeInterval(Double(i))) }
        XCTAssertNil(e.bytesPerSecond, "a stalled network shows no time left")
    }

    func testAResetHidesTheEstimateUntilFiveSecondsMore() {
        var e = TransferRateEstimator()
        let t0 = Date(timeIntervalSince1970: 0)
        for i in 0...6 { e.record(offset: Int64(i) * 500, at: t0.addingTimeInterval(Double(i))) }
        XCTAssertNotNil(e.bytesPerSecond)
        e.reset() // أوقفه المراسل، أو انقطعت الشبكة
        XCTAssertNil(e.bytesPerSecond)
        e.record(offset: 3_500, at: t0.addingTimeInterval(20))
        XCTAssertNil(e.bytesPerSecond)
    }

    /// «أقل من دقيقة»، ثم بالدقائق، ثم بالساعات، إلى الأقرب.
    func testTheTimeLeftIsRoundedToWordsNotSeconds() {
        XCTAssertEqual(RemainingTime(seconds: 0), .underAMinute)
        XCTAssertEqual(RemainingTime(seconds: 59.9), .underAMinute)
        XCTAssertEqual(RemainingTime(seconds: 60), .minutes(1))
        XCTAssertEqual(RemainingTime(seconds: 89), .minutes(1))
        XCTAssertEqual(RemainingTime(seconds: 90), .minutes(2))
        XCTAssertEqual(RemainingTime(seconds: 185), .minutes(3))
        XCTAssertEqual(RemainingTime(seconds: 59 * 60), .minutes(59))
        XCTAssertEqual(RemainingTime(seconds: 59.6 * 60), .hours(1), "never «about 60 minutes»")
        XCTAssertEqual(RemainingTime(seconds: 5_399), .hours(1))
        XCTAssertEqual(RemainingTime(seconds: 5_400), .hours(2))
        XCTAssertEqual(RemainingTime(seconds: 3 * 3_600 + 600), .hours(3))
    }

    func testBarsForFewPartsAreOnePerPart() {
        let b = ChunkBars(sizeBytes: 100, chunkSizeBytes: 10, confirmedOffset: 30, inFlightOffset: 30)
        XCTAssertEqual(b.totalParts, 10)
        XCTAssertEqual(b.confirmedParts, 3)
        XCTAssertEqual(b.inFlightPart, 4)
        XCTAssertEqual(b.bars, [.confirmed, .confirmed, .confirmed, .inFlight] + Array(repeating: .pending, count: 6))
    }

    func testManyPartsAreGroupedIntoTwelveBars() {
        let b = ChunkBars(sizeBytes: 1_000, chunkSizeBytes: 10, confirmedOffset: 500, inFlightOffset: 500)
        XCTAssertEqual(b.totalParts, 100)
        XCTAssertEqual(b.bars.count, ChunkBars.maxBars)
        XCTAssertEqual(b.bars.filter { $0 == .confirmed }.count, 6, "bars fully inside the first 50 parts")
        XCTAssertEqual(b.bars.filter { $0 == .inFlight }.count, 1)
    }

    func testLastPartAndCompletion() {
        let partial = ChunkBars(sizeBytes: 95, chunkSizeBytes: 10, confirmedOffset: 90, inFlightOffset: 90)
        XCTAssertEqual(partial.totalParts, 10)
        XCTAssertEqual(partial.confirmedParts, 9)
        let done = ChunkBars(sizeBytes: 95, chunkSizeBytes: 10, confirmedOffset: 95, inFlightOffset: nil)
        XCTAssertEqual(done.confirmedParts, 10)
        XCTAssertTrue(done.bars.allSatisfy { $0 == .confirmed })
        XCTAssertNil(done.inFlightPart)
    }
}
