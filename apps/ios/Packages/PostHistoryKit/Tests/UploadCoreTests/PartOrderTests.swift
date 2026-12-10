import XCTest
import PostHistoryAPI
@testable import UploadCore

/// الجزء الجاهز يُجدوَل أولًا، ثم يُكتب الذي بعده على القرص وهو في الطريق (ADR 0009، تعديل 2026-12-10 (ب)): الفجوة بين جزأين لا
/// تنتظر كتابة جزء. النافذة والميزانية المشتركة وأحجام الأجزاء والاستئناف كما هي.
final class PartOrderTests: XCTestCase {
    /// ما يجري بترتيبه: «write N» حين يُكتب جزء الموضع N على القرص، و«patch N» حين يُجدوَل PATCH الموضع N.
    private final class OrderLog: @unchecked Sendable {
        private let lock = NSLock()
        private var entries: [String] = []
        func add(_ entry: String) { lock.withLock { entries.append(entry) } }
        var all: [String] { lock.withLock { entries } }
    }

    func testTheReadyPartIsScheduledBeforeTheOneAfterItIsWritten() async throws {
        let dir = Fixtures.tempDir("part-order")
        let (source, bytes) = Fixtures.sourceFile(in: dir, bytes: 12)
        let log = OrderLog()
        // كل جزء من 4 بايت يُكتب دفعة واحدة؛ موضعه من محتواه (بايتات الملف الاصطناعي لا تتكرر).
        let slicer = ChunkSlicer(chunksDirectory: dir.appendingPathComponent("chunks")) { handle, data in
            let offset = bytes.range(of: data).map { bytes.distance(from: bytes.startIndex, to: $0.lowerBound) } ?? -1
            try handle.write(contentsOf: data)
            log.add("write \(offset)")
        }
        let transport = FakeTransport(script: [.hang, .hang, .hang])
        transport.onSchedule = { key in log.add("patch \(key.offset)") }
        let engine = UploadEngine(store: InMemoryUploadStateStore(), secrets: InMemoryUploadSecretStore(), api: FakeUploadAPI(), transport: transport,
                                  slicer: slicer, policy: Fixtures.smallChunks, timing: Fixtures.fastTiming)
        await engine.resumeAll()
        let rec = try await engine.enqueue(sourcePath: source.path, materialId: UUID(), kind: .original, filename: "clip.mov", mimeType: "video/quicktime")

        let firstPart = await eventually { log.all.count >= 3 }
        XCTAssertTrue(firstPart, "\(log.all)")
        XCTAssertEqual(log.all, ["write 0", "patch 0", "write 4"], "the first part goes as soon as it is on disk; the second is written while it is sent")

        await transport.finishHanging(accepting: bytes.prefix(4))
        let secondPart = await eventually { log.all.count >= 5 }
        XCTAssertTrue(secondPart, "\(log.all)")
        XCTAssertEqual(Array(log.all.dropFirst(3)), ["patch 4", "write 8"], "the ready part goes before the one after it is written")

        let current = await engine.record(rec.id)
        XCTAssertEqual(current?.confirmedOffset, 4)
        XCTAssertEqual(current?.inFlightOffset, 4)
        XCTAssertEqual(current?.prepared.map(\.offset), [4, 8], "the window of two parts is unchanged")
        XCTAssertEqual(transport.patches.map(\.length), [4, 4], "part sizes are unchanged")
    }

    func testAFullDiskWhileWritingAheadDoesNotStopThePartOnTheWire() async throws {
        let dir = Fixtures.tempDir("part-order-full")
        let (source, bytes) = Fixtures.sourceFile(in: dir, bytes: 12)
        let writes = FlagBox(false)
        let full = FlagBox(false)
        let slicer = ChunkSlicer(chunksDirectory: dir.appendingPathComponent("chunks")) { handle, data in
            if full.value { throw CocoaError(.fileWriteOutOfSpace) }
            try handle.write(contentsOf: data)
            writes.value = true
        }
        let transport = FakeTransport(script: [.hang, .ok, .ok])
        // الجزء الأول على القرص وفي الطريق، ثم يمتلئ القرص قبل أن يُكتب الذي بعده.
        transport.onSchedule = { key in if key.offset == 0 { full.value = true } }
        var timing = Fixtures.fastTiming
        timing.retryDelays = [0.05]
        let engine = UploadEngine(store: InMemoryUploadStateStore(), secrets: InMemoryUploadSecretStore(), api: FakeUploadAPI(), transport: transport,
                                  slicer: slicer, policy: Fixtures.smallChunks, timing: timing)
        await engine.resumeAll()
        let rec = try await engine.enqueue(sourcePath: source.path, materialId: UUID(), kind: .original, filename: "clip.mov", mimeType: "video/quicktime")

        let onTheWire = await engine.waitUntil(rec.id) { $0.inFlightOffset == 0 }
        XCTAssertEqual(onTheWire?.inFlightOffset, 0)
        try await Task.sleep(nanoseconds: 50_000_000)
        let stillGoing = await engine.record(rec.id)
        XCTAssertEqual(stillGoing?.phase, .transferring)
        XCTAssertEqual(stillGoing?.inFlightOffset, 0, "the part on the wire is not touched")
        XCTAssertEqual(stillGoing?.prepared.map(\.offset), [0], "nothing half-written is counted as prepared")
        XCTAssertTrue(writes.value)

        full.value = false
        await transport.finishHanging(accepting: bytes.prefix(4))
        let done = await engine.waitUntil(rec.id) { $0.phase.isTerminal }
        XCTAssertEqual(done?.phase, .verified(receiptNumber: "R-202610-000042"))
        XCTAssertEqual(transport.serverBytes, bytes)
    }
}
