import XCTest
import PostHistoryAPI
@testable import UploadCore

/// رمز الرفع يُطلب عند إنشاء رفع tus وحده (pre-create). سجل أُنشئت جلسته ولم يُنشأ رفعه بعد، وانقضى رمزه (الهاتف في الدرج أكثر من
/// ساعة)، فرفض الخادم الإنشاء ولا رفع خلفه: يجدّد رمزه بإعادة `POST /uploads` بمفتاحه نفسه ولا يفشل؛ كما في أندرويد
/// (ADR 0010، تعديل 2026-12-10). والحكم بالانقضاء للخادم لا لساعة الهاتف.
final class TokenRenewalTests: XCTestCase {
    typealias Harness = UploadEngineTests.Harness

    /// سجل أُنشئت جلسته برمز يرفضه الخادم الآن، ولم يُنشأ رفع tus له.
    private func sessionOnly(_ h: Harness, owner: UUID? = nil) throws -> UploadRecord {
        var rec = UploadRecord(materialId: UUID(), kind: .original, sourcePath: h.source.path, filename: "clip.mov", mimeType: "video/quicktime",
                               sizeBytes: Int64(h.bytes.count))
        rec.ownerAccount = owner
        rec.phase = .creatingUpload
        rec.sha256Hex = SHA256Stream.hex(of: h.bytes)
        rec.chunkSizeBytes = 4
        rec.remote = RemoteSession(uploadSessionId: h.api.sessionId, tusEndpoint: Self.endpoint,
                                   tusMetadata: ["upload_session_id": h.api.sessionId.uuidString.lowercased()], partSizeBytes: 16_777_216,
                                   checksumAlgorithm: "sha256", expiresAt: Date().addingTimeInterval(20 * 3600),
                                   uploadTokenExpiresAt: Date().addingTimeInterval(-1))
        try h.sharedStore.save(rec)
        try h.sharedSecrets.setToken("upload-token-lapsed", for: rec.id)
        h.transport.lapsedToken = "upload-token-lapsed"
        return rec
    }

    private static let endpoint = URL(string: "https://ingest.example.invalid/files/")!

    func testALapsedTokenBeforeTheUploadExistsIsRenewedUnderTheRecordsOwnKeyAndTheTransferGoesOn() async throws {
        let h = Harness(name: "renew")
        let rec = try sessionOnly(h)
        h.api.token = "upload-token-renewed"
        await h.engine.resumeAll()
        let done = await h.engine.waitUntil(rec.id) { $0.phase.isTerminal }
        XCTAssertEqual(done?.phase, .verified(receiptNumber: "R-202610-000042"))
        XCTAssertEqual(h.api.createKeys, [rec.createIdempotencyKey], "one repeat of POST /uploads, under the record's own key")
        XCTAssertEqual(h.transport.creates.map(\.token), ["upload-token-lapsed", "upload-token-renewed"], "refused, renewed, created")
        XCTAssertEqual(h.transport.serverBytes, h.bytes)
    }

    func testARenewedTokenTheServerRefusesTooEndsTheRecordInsteadOfRenewingForever() async throws {
        // الجلسة نفسها تجاوزت عمرها: الرمز الذي يعطيه الخادم يُرفض هو أيضًا.
        let h = Harness(name: "renew-refused")
        let rec = try sessionOnly(h)
        h.api.token = "upload-token-lapsed"
        await h.engine.resumeAll()
        let done = await h.engine.waitUntil(rec.id) { $0.phase.isTerminal }
        XCTAssertEqual(done?.phase, .failed(.expired))
        XCTAssertEqual(h.api.createBodies.count, 1, "one renewal, no loop")
        XCTAssertEqual(h.transport.creates.count, 2)
    }

    func testASessionPastCreatedWithNoUploadBehindItEndsAsExpired() async throws {
        // الخادم لا يعطي رمزًا جديدًا (409: الجلسة تجاوزت `created`)، ولا رفع خلفها.
        let h = Harness(name: "renew-conflict")
        let rec = try sessionOnly(h)
        h.api.createError = .conflict
        await h.engine.resumeAll()
        let done = await h.engine.waitUntil(rec.id) { $0.phase.isTerminal }
        XCTAssertEqual(done?.phase, .failed(.expired))
        XCTAssertEqual(h.api.createBodies.count, 1)
        XCTAssertEqual(h.transport.creates.count, 1)
    }

    func testAnUploadWhoseCreationAnswerWasLostIsAdoptedWithALapsedTokenAndNoRenewal() async throws {
        // رفع tus أُنشئ وضاع ردّه، ثم انقضى الرمز: الإنشاء يُرفض (403)، والرفع يوجد برابطه الحتمي، فلا حاجة إلى رمز جديد.
        let h = Harness(name: "renew-adopt")
        let rec = try sessionOnly(h)
        h.transport.created = true
        h.transport.uploadURL = UploadEngine.deterministicUploadURL(endpoint: Self.endpoint, sessionId: h.api.sessionId)
        await h.engine.resumeAll()
        let done = await h.engine.waitUntil(rec.id) { $0.phase.isTerminal }
        XCTAssertEqual(done?.phase, .verified(receiptNumber: "R-202610-000042"))
        XCTAssertEqual(h.api.createBodies.count, 0)
        XCTAssertGreaterThanOrEqual(h.transport.headCalls, 1, "the upload is found through its deterministic URL")
        XCTAssertEqual(h.transport.serverBytes, h.bytes)
    }

    func testALapsedTokenIsRenewedOnlyInItsOwnersName() async throws {
        let h = Harness(name: "renew-owner")
        let rec = try sessionOnly(h, owner: UUID())
        await h.engine.setAccountScope(AccountScope(current: UUID()))
        await h.engine.resumeAll()
        let parked = await eventually { await h.engine.waitingForOwner().contains(rec.id) }
        XCTAssertTrue(parked, "another account is signed in: the record waits for its owner, not failed")
        XCTAssertEqual(h.api.createBodies.count, 0)
        let now = await h.engine.record(rec.id)
        XCTAssertEqual(now?.phase, .creatingUpload)
    }

    func testAPhoneClockAheadOfTheServerDoesNotRenewAValidToken() async throws {
        // ساعة الهاتف بعد انتهاء الرمز بيوم، والخادم يقبله: لا تجديد ولا فشل.
        var env = UploadEngine.Environment()
        env.now = { Date().addingTimeInterval(24 * 3600) }
        let h = Harness(name: "renew-skew", environment: env)
        let rec = try sessionOnly(h)
        h.transport.lapsedToken = nil
        await h.engine.resumeAll()
        let done = await h.engine.waitUntil(rec.id) { $0.phase.isTerminal }
        XCTAssertEqual(done?.phase, .verified(receiptNumber: "R-202610-000042"))
        XCTAssertEqual(h.api.createBodies.count, 0)
    }
}
