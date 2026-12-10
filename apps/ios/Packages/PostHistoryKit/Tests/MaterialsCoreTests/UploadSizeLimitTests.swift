import XCTest
@testable import MaterialsCore

/// الحدّ من العقد المولَّد (CI يعيد توليده ويفشل إن اختلف عن `contracts/openapi.yaml`)، ويُفحص عند الاختيار قبل أي مادة.
final class UploadSizeLimitTests: XCTestCase {
    func testTheLimitIsTheContractsMaximumForOneUploadSession() {
        XCTAssertEqual(UploadSizeLimit.maxBytes, 2_147_483_648)
        XCTAssertEqual(UploadSizeLimit.maxGiB, 2)
    }

    func testAFileOverTheLimitIsRefusedAtThePickAndOneAtTheLimitIsNot() {
        XCTAssertFalse(UploadSizeLimit.exceeds(UploadSizeLimit.maxBytes))
        XCTAssertTrue(UploadSizeLimit.exceeds(UploadSizeLimit.maxBytes + 1))
        XCTAssertTrue(UploadSizeLimit.exceeds(4 << 30))
        // حجم لم يُعرف: يحكم الخادم، والاختيار لا يخمّن.
        XCTAssertFalse(UploadSizeLimit.exceeds(0))
        XCTAssertFalse(UploadSizeLimit.exceeds(-1))
    }
}
