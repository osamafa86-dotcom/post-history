import XCTest
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import PostHistoryAPI
@testable import UploadCore

/// النسبة الحيّة (ADR 0009، تعديل 2026-12-10): ما غادر الهاتف من الجزء الجاري يُعرض فوق المؤكد، أربع مرات في الثانية حدًّا أعلى
/// وبخطوة 0.5% على الأقل، ولا ينزل أثناء الجزء، ويعود إلى المؤكد عند فشل الجزء أو إيقافه، ولا يُحفظ ولا يُستأنف منه.
final class LiveProgressTests: XCTestCase {
    /// ملف 1000 بايت بأجزاء 400 بايت: الجزء الأول يؤكده الخادم (400)، والثاني (400 إلى 800) في الطريق.
    private struct Rig {
        static let size = 1000
        static let part: Int64 = 400

        let dir: URL
        let source: URL
        let bytes: Data
        let store: CountingStateStore
        let secrets: InMemoryUploadSecretStore
        let transport: FakeTransport
        let clock: LiveClock
        let log: EventLog
        let engine: UploadEngine

        init(name: String, script: [FakeTransport.Behavior]) {
            dir = Fixtures.tempDir(name)
            (source, bytes) = Fixtures.sourceFile(in: dir, bytes: Self.size)
            store = CountingStateStore()
            secrets = InMemoryUploadSecretStore()
            transport = FakeTransport(script: script)
            clock = LiveClock()
            log = EventLog()
            engine = Self.makeEngine(store: store, secrets: secrets, transport: transport, dir: dir, clock: clock)
        }

        static func makeEngine(store: CountingStateStore, secrets: InMemoryUploadSecretStore, transport: FakeTransport, dir: URL, clock: LiveClock) -> UploadEngine {
            var policy = ChunkSizePolicy()
            policy.foregroundBytes = part
            policy.preparedWindow = 2
            var env = UploadEngine.Environment()
            env.now = { clock.now() }
            return UploadEngine(store: store, secrets: secrets, api: FakeUploadAPI(), transport: transport,
                                slicer: ChunkSlicer(chunksDirectory: dir.appendingPathComponent("chunks")), policy: policy,
                                timing: Fixtures.fastTiming, environment: env)
        }

        /// يشترك في الأحداث قبل الإدخال، ثم ينتظر حتى يؤكد الخادم الجزء الأول ويعلق الثاني في الطريق.
        func startWithSecondPartInFlight() async throws -> UUID {
            await engine.resumeAll()
            log.watch(await engine.events())
            let rec = try await engine.enqueue(sourcePath: source.path, materialId: UUID(), kind: .original, filename: "clip.mov", mimeType: "video/quicktime")
            let transport = self.transport
            let hanging = await eventually { transport.lock.withLock { !transport.pendingKeys.isEmpty } }
            XCTAssertTrue(hanging, "the second part is on its way")
            // والجزء الذي بعده مكتوب على القرص (يُكتب والثاني في الطريق)، فلا حفظ بعد هذا إلا بحدث.
            let current = await engine.waitUntil(rec.id) { $0.confirmedOffset == Self.part && $0.inFlightOffset == Self.part && $0.prepared.count == 2 }
            XCTAssertEqual(current?.confirmedOffset, Self.part)
            XCTAssertEqual(current?.inFlightOffset, Self.part)
            return rec.id
        }

        func stop() { log.stop() }
    }

    func testBytesLeavingThePhoneAreShownLiveAboveTheConfirmedOffset() async throws {
        let rig = Rig(name: "live-shown", script: [.ok, .hang])
        defer { rig.stop() }
        let id = try await rig.startWithSecondPartInFlight()

        rig.clock.advance(1)
        await rig.transport.reportSent(100)
        let shown = await eventually { rig.log.sent == [500] }
        XCTAssertTrue(shown, "\(rig.log.offsets)")
        XCTAssertEqual(rig.log.offsets, ["confirmed 400", "sent 500"])
        let rec = await rig.engine.record(id)
        XCTAssertEqual(rec?.confirmedOffset, 400, "what left the phone does not move the confirmed offset")
        XCTAssertEqual(rec?.inFlightOffset, 400)
    }

    func testLiveUpdatesAreAtMostFourASecondAndAtLeastHalfAPercent() async throws {
        let rig = Rig(name: "live-throttle", script: [.ok, .hang])
        defer { rig.stop() }
        _ = try await rig.startWithSecondPartInFlight()

        rig.clock.advance(1)
        await rig.transport.reportSent(100)   // 500: يُعرض
        await rig.transport.reportSent(150)   // اللحظة نفسها: يُمسك
        rig.clock.advance(0.1)
        await rig.transport.reportSent(200)   // بعد 0.1 ث: يُمسك
        rig.clock.advance(0.2)
        await rig.transport.reportSent(202)   // بعد 0.3 ث من آخر عرض: يُعرض
        rig.clock.advance(1)
        await rig.transport.reportSent(204)   // 0.2% من الملف: يُمسك
        rig.clock.advance(1)
        await rig.transport.reportSent(207)   // 0.5%: يُعرض
        let three = await eventually { rig.log.sent.count >= 3 }
        XCTAssertTrue(three, "\(rig.log.offsets)")
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(rig.log.sent, [500, 602, 607])
    }

    func testTheThrottleShowsAtMostFourUpdatesInASecondOfReports() {
        var throttle = LiveSendThrottle(confirmedOffset: 0)
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        var shown: [Int64] = []
        // مئة بلاغ في ثانية واحدة، 1% من الملف في كلٍّ منها: أسرع بكثير من الحد.
        for i in 1...100 {
            let at = start.addingTimeInterval(Double(i - 1) / 100)
            if let s = throttle.record(sentOffset: Int64(i) * 10, sizeBytes: 1000, at: at) { shown.append(s) }
        }
        XCTAssertLessThanOrEqual(shown.count, 4, "\(shown)")
        XCTAssertGreaterThanOrEqual(shown.count, 3, "\(shown)")
        XCTAssertEqual(shown, shown.sorted())
        XCTAssertEqual(throttle.sentOffset, 1000, "the highest sent offset is kept even when it is not shown")
    }

    func testTheShownProgressNeverGoesDownNorPastThePart() async throws {
        let rig = Rig(name: "live-monotonic", script: [.ok, .hang])
        defer { rig.stop() }
        let id = try await rig.startWithSecondPartInFlight()

        rig.clock.advance(1)
        await rig.transport.reportSent(300)    // 700
        rig.clock.advance(1)
        await rig.transport.reportSent(100)    // بلاغ متأخر أقل: لا ينزل
        rig.clock.advance(1)
        await rig.transport.reportSent(320)    // 720
        rig.clock.advance(1)
        await rig.transport.reportSent(5_000)  // لا يتجاوز نهاية الجزء: 800
        let three = await eventually { rig.log.sent.count >= 3 }
        XCTAssertTrue(three, "\(rig.log.offsets)")
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(rig.log.sent, [700, 720, 800])
        let rec = await rig.engine.record(id)
        XCTAssertEqual(rec?.confirmedOffset, 400)
    }

    func testAFailedPartFallsBackToTheConfirmedOffsetAtOnceEvenWithoutANetwork() async throws {
        let rig = Rig(name: "live-fail", script: [.ok, .hang, .hang])
        defer { rig.stop() }
        let id = try await rig.startWithSecondPartInFlight()

        rig.clock.advance(1)
        await rig.transport.reportSent(300)
        _ = await eventually { rig.log.sent == [700] }
        // الهاتف بلا شبكة: HEAD لا يصل، والعودة إلى المؤكد لا تنتظره.
        rig.transport.lock.withLock { rig.transport.headError = .transport("offline") }
        await rig.transport.failHanging(.transport("reset"))

        let reverted = await eventually { rig.log.offsets.count >= 3 }
        XCTAssertTrue(reverted, "\(rig.log.offsets)")
        let offsets = rig.log.offsets
        let i = try XCTUnwrap(offsets.firstIndex(of: "sent 700"))
        XCTAssertEqual(offsets[i + 1], "confirmed 400", "\(offsets)")
        let rec = await rig.engine.record(id)
        XCTAssertEqual(rec?.confirmedOffset, 400)
    }

    func testPausingFallsBackToTheConfirmedOffsetAndLateReportsAreIgnored() async throws {
        let rig = Rig(name: "live-pause", script: [.ok, .hang])
        defer { rig.stop() }
        let id = try await rig.startWithSecondPartInFlight()
        let key = TusTaskKey(uploadId: id, offset: Rig.part)

        rig.clock.advance(1)
        await rig.transport.reportSent(300)
        _ = await eventually { rig.log.sent == [700] }
        await rig.engine.pause(id)
        // آخر بلاغ من المهمة الملغاة يصل متأخرًا.
        rig.clock.advance(1)
        await rig.transport.reportSent(350, key: key)
        _ = await eventually { rig.log.offsets.last == "confirmed 400" }
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(rig.log.offsets, ["confirmed 400", "sent 700", "confirmed 400"])
    }

    func testACancelledUploadIgnoresLateReports() async throws {
        let rig = Rig(name: "live-cancel", script: [.ok, .hang])
        defer { rig.stop() }
        let id = try await rig.startWithSecondPartInFlight()
        let key = TusTaskKey(uploadId: id, offset: Rig.part)

        await rig.engine.cancel(id)
        rig.clock.advance(1)
        await rig.transport.reportSent(300, key: key)
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertTrue(rig.log.sent.isEmpty, "\(rig.log.offsets)")
    }

    func testLiveBytesAreNeverSavedAndAResumeStartsFromTheServerOffset() async throws {
        let rig = Rig(name: "live-not-saved", script: [.ok, .hang])
        defer { rig.stop() }
        let id = try await rig.startWithSecondPartInFlight()
        let savesBefore = rig.store.saves

        for sent in [100, 200, 300] as [Int64] {
            rig.clock.advance(1)
            await rig.transport.reportSent(sent)
        }
        _ = await eventually { rig.log.sent == [500, 600, 700] }
        XCTAssertEqual(rig.log.sent, [500, 600, 700])
        XCTAssertEqual(rig.store.saves, savesBefore, "live progress writes nothing to disk")
        XCTAssertEqual(rig.store.stored(id)?.confirmedOffset, 400)
        XCTAssertEqual(rig.store.stored(id)?.inFlightOffset, 400)
        let inMemory = await rig.engine.record(id)
        XCTAssertEqual(inMemory?.confirmedOffset, 400)

        // التطبيق يُنهى والجزء لم يكتمل: الإطلاق التالي يسأل الخادم (HEAD) ويستأنف من موضعه، لا مما غادر الهاتف.
        let uploadURL = try XCTUnwrap(rig.store.stored(id)?.tusUploadURL)
        let server = FakeTransport(script: [.ok, .ok])
        server.lock.withLock {
            server.created = true
            server.uploadURL = uploadURL
            server.serverOffset = Rig.part
            server.serverBytes = rig.bytes.prefix(Int(Rig.part))
        }
        let relaunched = Rig.makeEngine(store: rig.store, secrets: rig.secrets, transport: server, dir: rig.dir, clock: rig.clock)
        await relaunched.resumeAll()
        let done = await relaunched.waitUntil(id) { $0.phase.isTerminal }
        XCTAssertEqual(done?.phase, .verified(receiptNumber: "R-202610-000042"))
        XCTAssertEqual(server.headCalls, 1)
        XCTAssertEqual(server.patches.first?.offset, 400, "the resume starts from the server's offset")
        XCTAssertEqual(server.serverBytes, rig.bytes)
    }

    /// النقل الحقيقي (URLSession) يوصل تقدّم إرسال الجسم إلى المفوَّض قبل النتيجة وبعدها، ولا يتجاوز طول الجزء.
    func testTheTransportReportsBodyBytesAsTheyLeave() async throws {
        let stub = try PacedTusStub(mode: .drain(bytesPerStep: 1 << 20, pauseMs: 30))
        defer { stub.stop() }
        let length = 16 << 20
        let dir = Fixtures.tempDir("live-transport")
        let chunkFile = dir.appendingPathComponent("chunk.bin")
        try Data(count: length).write(to: chunkFile)
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 600
        let transport = URLSessionTusTransport(configuration: config)
        let collector = SendCollector()
        await transport.setDelegate(collector)
        let key = TusTaskKey(uploadId: UUID(), offset: 0)
        try await transport.schedulePatch(TusPatchRequest(
            key: key, uploadURL: URL(string: "http://127.0.0.1:\(stub.port)/files/stub")!, token: "t",
            chunk: PreparedChunk(offset: 0, length: Int64(length), fileName: "chunk.bin"), chunkFile: chunkFile))

        let finished = await eventually(timeout: 60) { collector.outcome != nil }
        XCTAssertTrue(finished)
        XCTAssertEqual(collector.outcome, .completed(newOffset: Int64(length)))
        let reported = await eventually { !collector.sent.isEmpty }
        XCTAssertTrue(reported, "body progress reaches the delegate")
        XCTAssertTrue(collector.sent.allSatisfy { $0 > 0 && $0 <= Int64(length) }, "\(collector.sent)")
        XCTAssertTrue(collector.keys.allSatisfy { $0 == key })
    }
}

/// ساعة لا تتقدم إلا بطلب الاختبار.
private final class LiveClock: @unchecked Sendable {
    private let lock = NSLock()
    private var current = Date(timeIntervalSince1970: 1_800_000_000)
    func now() -> Date { lock.withLock { current } }
    func advance(_ seconds: TimeInterval) { lock.withLock { current = current.addingTimeInterval(seconds) } }
}

/// أحداث المحرّك بالترتيب كما تصل الواجهة.
private final class EventLog: @unchecked Sendable {
    private let lock = NSLock()
    private var events: [UploadEvent] = []
    private var watcher: Task<Void, Never>?

    func watch(_ stream: AsyncStream<UploadEvent>) {
        let task = Task { [weak self] in
            for await event in stream { self?.append(event) }
        }
        lock.withLock { watcher = task }
    }

    func stop() { lock.withLock { watcher }?.cancel() }

    private func append(_ event: UploadEvent) { lock.withLock { events.append(event) } }

    /// أحداث المواضع وحدها بالترتيب: «sent N» للحيّ، و«confirmed N» لما أكّده الخادم.
    var offsets: [String] {
        lock.withLock {
            events.compactMap { event -> String? in
                switch event {
                case .sending(_, let sent, _): return "sent \(sent)"
                case .progress(_, let confirmed, _): return "confirmed \(confirmed)"
                default: return nil
                }
            }
        }
    }

    var sent: [Int64] {
        lock.withLock {
            events.compactMap { event -> Int64? in
                if case .sending(_, let sent, _) = event { return sent }
                return nil
            }
        }
    }
}

/// مخزن يعدّ مرات الحفظ: التقدم الحيّ لا يكتب على القرص.
private final class CountingStateStore: UploadStateStore, @unchecked Sendable {
    private let lock = NSLock()
    private let inner = InMemoryUploadStateStore()
    private var count = 0

    var saves: Int { lock.withLock { count } }
    func stored(_ id: UUID) -> UploadRecord? { (try? inner.loadAll())?.first { $0.id == id } }

    func loadAll() throws -> [UploadRecord] { try inner.loadAll() }
    func save(_ record: UploadRecord) throws {
        lock.withLock { count += 1 }
        try inner.save(record)
    }
    func remove(id: UUID) throws { try inner.remove(id: id) }
}

/// مفوَّض نقل يسجّل بلاغات الإرسال ونتيجة المهمة.
private final class SendCollector: TusTransportDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var reports: [(key: TusTaskKey, bytes: Int64)] = []
    private var finished: TusPatchOutcome?

    var sent: [Int64] { lock.withLock { reports.map { $0.bytes } } }
    var keys: [TusTaskKey] { lock.withLock { reports.map { $0.key } } }
    var outcome: TusPatchOutcome? { lock.withLock { finished } }

    func patchDidFinish(_ key: TusTaskKey, _ outcome: TusPatchOutcome) async { lock.withLock { finished = outcome } }
    func patchDidSend(_ key: TusTaskKey, bytesSent: Int64) async { lock.withLock { reports.append((key, bytesSent)) } }
}
