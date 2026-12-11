import XCTest
import PostHistoryAPI
@testable import MaterialsCore

/// قائمة الأماكن (ADR 0126): اللقطة المضمّنة هي ملف العقد، والمحافظة من القائمة وحدها، والمنطقة من مناطق المحافظة بالبحث أو
/// نصًّا، والمكان المتذكَّر بمحافظة ليست من القائمة يُختار من جديد، والتحديث من `GET /places` بـ `ETag` مع حفظ آخر رد.
final class PlacesTests: XCTestCase {
    private var repoRoot: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../../..").standardized
    }

    private func area(_ ar: String, _ en: String, _ kind: PlaceArea.Kind = .village) -> PlaceArea {
        PlaceArea(code: nil, nameAr: ar, nameEn: en, kind: kind)
    }

    /// قائمة صغيرة بمحافظتين من إقليمين، ومناطق بترتيب أسمائها العربية كما في العقد.
    private func sample(version: String = "2026-12-11", nablusAreas: [PlaceArea]? = nil) -> Places {
        Places(version: version, source: "test", governorates: [
            PlaceGovernorate(code: "PS0104", nameAr: "نابلس", nameEn: "Nablus", region: .westBank, areas: nablusAreas ?? [
                area("بلاطة البلد", "Balata al-Balad"), area("حوارة", "Huwwara", .town), area("مخيم بلاطة", "Balata Camp", .camp),
                area("نابلس", "Nablus", .city),
            ]),
            PlaceGovernorate(code: "PS0203", nameAr: "دير البلح", nameEn: "Deir al-Balah", region: .gazaStrip, areas: [
                area("دير البلح", "Deir al-Balah", .city), area("مخيم النصيرات", "Nuseirat Camp", .camp),
                area("النصيرات", "An-Nuseirat", .town), area("الزوايدة", "Az-Zawayda", .town),
            ]),
        ])
    }

    private func catalog(_ places: Places? = nil) throws -> PlaceCatalog { try XCTUnwrap(PlaceCatalog(places: places ?? sample())) }

    private func data(_ places: Places) throws -> Data { try CodableHelper().jsonEncoder.encode(places) }

    // MARK: اللقطة المضمّنة

    /// اللقطة نسخة من ملف العقد بايتًا ببايت؛ إن تغيّر الملف ولم تُعَد اللقطة يفشل هذا (`scripts/generate-places.sh`).
    func testTheBundledSnapshotIsTheContractFile() throws {
        let contract = try Data(contentsOf: repoRoot.appendingPathComponent("contracts/places/palestine.json"))
        let snapshot = try Data(contentsOf: XCTUnwrap(PlaceCatalog.snapshotURL, "the snapshot is a MaterialsCore resource"))
        XCTAssertEqual(snapshot, contract, "run apps/ios/scripts/generate-places.sh after changing contracts/places/palestine.json")
        XCTAssertEqual(PlaceCatalog(data: contract), PlaceCatalog.bundled)
    }

    func testTheBundledListHasTheSixteenGovernoratesEachWithAreas() {
        let bundled = PlaceCatalog.bundled
        XCTAssertEqual(bundled.governorates.count, 16)
        XCTAssertEqual(Set(bundled.governorates.map(\.nameAr)).count, 16, "unique Arabic names: the stored value")
        XCTAssertEqual(bundled.regions.map(\.governorates.count), [11, 5], "West Bank then the Gaza Strip")
        for governorate in bundled.governorates {
            XCTAssertFalse(governorate.areas.isEmpty, governorate.nameAr)
            XCTAssertEqual(Set(governorate.areas.map(\.nameAr)).count, governorate.areas.count, "no duplicate area in \(governorate.nameAr)")
            XCTAssertTrue(governorate.areas.allSatisfy { $0.kind != .unknownDefaultOpenApi }, governorate.nameAr)
        }
        // الأماكن التي يحملها المراسلون في ذاكرتهم اليوم (لقطة بناء 22: «نابلس · نابلس»).
        XCTAssertTrue(bundled.isListed(governorate: "نابلس"))
        XCTAssertNotNil(bundled.area(named: "نابلس", in: "نابلس"))
        XCTAssertTrue(bundled.isListed(governorate: "دير البلح"))
        // البحث في القائمة الفعلية: «نصيرات» تجد المدينة والمخيم معًا، و«الشاطئ» بهمزتها تجد «مخيم الشاطىء» كما كُتب في القائمة.
        XCTAssertEqual(Set(bundled.search("نصيرات", in: "دير البلح").map(\.nameAr)), ["النصيرات", "مخيم النصيرات"])
        XCTAssertEqual(bundled.search("الشاطئ", in: "غزة").map(\.nameAr), ["مخيم الشاطىء"])
        XCTAssertFalse(bundled.isListed(governorate: "رام الله"), "the official name is «رام الله والبيرة»: typed names are picked again")
    }

    func testAListWithoutGovernoratesOrWithDuplicateNamesIsRejected() {
        XCTAssertNil(PlaceCatalog(places: Places(version: "2026-12-11", source: "x", governorates: [])))
        let g = PlaceGovernorate(code: "a", nameAr: "غزة", nameEn: "Gaza", region: .gazaStrip, areas: [])
        XCTAssertNil(PlaceCatalog(places: Places(version: "2026-12-11", source: "x", governorates: [g, g])))
        XCTAssertNil(PlaceCatalog(data: Data("{\"governorates\":[]}".utf8)))
        XCTAssertNil(PlaceCatalog(data: Data("not json".utf8)))
    }

    // MARK: المحافظة والمنطقة

    func testAreasAreTheChosenGovernoratesOnly() throws {
        let c = try catalog()
        XCTAssertEqual(c.areas(of: "نابلس").map(\.nameAr), ["بلاطة البلد", "حوارة", "مخيم بلاطة", "نابلس"])
        XCTAssertEqual(c.areas(of: "دير البلح").count, 4)
        XCTAssertEqual(c.areas(of: "رام الله"), [], "a governorate outside the list has no areas")
        XCTAssertEqual(c.search("", in: "نابلس").map(\.nameAr), c.areas(of: "نابلس").map(\.nameAr), "no query: the whole list in order")
        XCTAssertEqual(c.search("نصيرات", in: "نابلس"), [], "the search never leaves the chosen governorate")
        XCTAssertEqual(c.regions.map(\.textKey), ["place.region.west_bank", "place.region.gaza_strip"])
    }

    func testSearchRanksPrefixThenWordThenContainsAndFoldsArabic() throws {
        let c = try catalog()
        // «نصيرات»: لا اسم يبدأ بها، وكلمة تبدأ بها بعد «ال» في الاسمين، فبترتيب القائمة.
        XCTAssertEqual(c.search("نصيرات", in: "دير البلح").map(\.nameAr), ["مخيم النصيرات", "النصيرات"])
        // «النص»: يبدأ بها «النصيرات» (الرتبة الأولى) قبل «مخيم النصيرات» (كلمة فيه).
        XCTAssertEqual(c.search("النص", in: "دير البلح").map(\.nameAr), ["النصيرات", "مخيم النصيرات"])
        XCTAssertEqual(c.search("بلاط", in: "نابلس").map(\.nameAr), ["بلاطة البلد", "مخيم بلاطة"])
        XCTAssertEqual(c.search("لاط", in: "نابلس").map(\.nameAr), ["بلاطة البلد", "مخيم بلاطة"], "contains, last")
        XCTAssertEqual(c.search("بلاطه", in: "نابلس").map(\.nameAr), ["بلاطة البلد", "مخيم بلاطة"], "ta marbuta folds")
        XCTAssertEqual(c.search("  huw  ", in: "نابلس").map(\.nameAr), ["حوارة"], "English names, case and spaces ignored")
        XCTAssertEqual(c.search("زاويدة", in: "دير البلح"), [], "a different spelling is not guessed")
    }

    /// المحافظة من القائمة وحدها؛ والمنطقة من القائمة أو نصًّا بحدّ العقد.
    func testThePlaceMustUseAListedGovernorate() throws {
        let c = try catalog()
        var d = MaterialDraft()
        d.files = [.init(relativePath: "Uploads/a.jpg", filename: "a.jpg", sizeBytes: 1, mimeType: "image/jpeg", isVideo: false, durationSeconds: nil)]
        d.title = "توزيع مساعدات"
        d.materialTypes = [.report]
        d.tags = ["مساعدات"]
        d.priority = .normal
        d.displayMode = .realName
        d.formVersion = 1

        XCTAssertEqual(SendReadiness.firstReason(d, form: .ready, places: c), .place, "nothing chosen yet")
        d.governorate = "نابلس"
        XCTAssertEqual(SendReadiness.firstReason(d, form: .ready, places: c), .place, "an area is still needed")
        d.city = "نابلس"
        XCTAssertNil(SendReadiness.firstReason(d, form: .ready, places: c))

        d.city = "خربة صغيرة ليست في القائمة"
        XCTAssertNil(SendReadiness.firstReason(d, form: .ready, places: c), "an area typed by the reporter is accepted")
        d.city = String(repeating: "م", count: AreaText.maxLength + 1)
        XCTAssertEqual(SendReadiness.firstReason(d, form: .ready, places: c), .areaTooLong)
        XCTAssertTrue(DraftValidator.fieldIssues(d).contains(.cityTooLong))
        XCTAssertNil(DraftValidator.materialCreate(d, dynamicFields: [:]))

        d.city = "رام الله"
        d.governorate = "رام الله"
        XCTAssertEqual(SendReadiness.firstReason(d, form: .ready, places: c), .placeNotListed, "typed before the list: pick from it")
        XCTAssertEqual(DraftValidator.fieldIssues(d, places: c), [.governorateNotListed])
        XCTAssertEqual(DraftValidator.fieldIssues(d), [], "without a list only the shape is checked")
        d.governorate = "نابلس "
        XCTAssertEqual(SendReadiness.firstReason(d, form: .ready, places: c), .placeNotListed, "the stored name must match exactly")
    }

    func testTypedAreasAreNormalizedAndBounded() {
        XCTAssertEqual(AreaText.normalize("  خربة\n  الطويل \u{200F}"), "خربة الطويل")
        XCTAssertTrue(AreaText.isValid("خربة الطويل"))
        XCTAssertFalse(AreaText.isValid(" \n "))
        XCTAssertTrue(AreaText.isValid(String(repeating: "م", count: 64)))
        XCTAssertFalse(AreaText.isValid(String(repeating: "م", count: 65)))
        XCTAssertEqual(AreaText.maxLength, MaterialCreate.cityRule.maxLength)
    }

    func testTheListedPlaceIsShownInTheInterfaceLanguage() throws {
        let c = try catalog()
        XCTAssertEqual(c.display(governorate: "نابلس", city: "مخيم بلاطة", languageCode: "en").governorate, "Nablus")
        XCTAssertEqual(c.display(governorate: "نابلس", city: "مخيم بلاطة", languageCode: "en").city, "Balata Camp")
        XCTAssertEqual(c.display(governorate: "نابلس", city: "خربة مكتوبة", languageCode: "en").city, "خربة مكتوبة", "typed text stays as typed")
        XCTAssertEqual(c.display(governorate: "نابلس", city: "مخيم بلاطة", languageCode: "ar").city, "مخيم بلاطة")
        XCTAssertEqual(c.display(governorate: "رام الله", city: "البيرة", languageCode: "en").governorate, "رام الله")
    }

    // MARK: المكان المتذكَّر

    /// «من آخر إرسال» يعمل كما كان لمحافظة من القائمة؛ ومحافظة كُتبت نصًّا قبل القائمة لا تُملأ، فيختار المراسل من جديد.
    func testARememberedGovernorateOutsideTheListIsPickedAgain() throws {
        let c = try catalog()
        var memory = ReporterMemory()
        XCTAssertEqual(memory.placeState(in: c), .none)

        memory.rememberSend(governorate: "نابلس", city: "نابلس", tags: [])
        XCTAssertEqual(memory.placeState(in: c), .listed)
        var listed = MaterialDraft()
        memory.prefill(&listed, places: c)
        XCTAssertEqual([listed.governorate, listed.city], ["نابلس", "نابلس"])
        XCTAssertTrue(memory.isRemembered(governorate: listed.governorate, city: listed.city))

        memory.rememberSend(governorate: "دير البلح", city: "حي كتبه المراسل", tags: [])
        var typedArea = MaterialDraft()
        memory.prefill(&typedArea, places: c)
        XCTAssertEqual(typedArea.city, "حي كتبه المراسل", "a typed area is remembered as typed")

        let old = ReporterMemory(governorate: "Gaza", city: "الرمال", displayMode: .network)
        XCTAssertEqual(old.placeState(in: c), .notListed)
        var fresh = MaterialDraft()
        old.prefill(&fresh, places: c)
        XCTAssertEqual(fresh.governorate, "", "not filled: the reporter picks from the list")
        XCTAssertEqual(fresh.city, "")
        XCTAssertEqual(fresh.displayMode, .network, "the rest of the memory still applies")
        XCTAssertTrue(SendReadiness.reasons(fresh, form: .ready, places: c).contains(.place))

        var picked = fresh
        picked.governorate = "دير البلح"; picked.city = "النصيرات"
        var updated = old
        updated.rememberSend(governorate: picked.governorate, city: picked.city, tags: [])
        XCTAssertEqual(updated.placeState(in: c), .listed, "the next send remembers the listed place")
    }

    // MARK: التحديث من الخادم

    private actor Calls {
        var conditions: [String?] = []
        func record(_ etag: String?) { conditions.append(etag) }
    }

    private func tempFile() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("places-\(UUID().uuidString)").appendingPathExtension("json")
    }

    func testTheStoreStartsFromTheSnapshotThenKeepsTheLastResponseWithItsETag() async throws {
        let file = tempFile()
        defer { try? FileManager.default.removeItem(at: file) }
        let bundled = try catalog(sample(version: "2026-12-11"))
        let store = PlacesStore(fileURL: file, bundled: bundled)
        XCTAssertEqual(store.current(), bundled, "first run offline: the snapshot")
        XCTAssertNil(store.etag, "no condition for the snapshot")

        let calls = Calls()
        let newer = sample(version: "2026-12-20", nablusAreas: [area("نابلس", "Nablus", .city), area("عصيرة الشمالية", "Asira ash-Shamaliya", .town)])
        let body = try data(newer)
        let first = try await store.refresh { etag in await calls.record(etag); return .modified(body, etag: "\"v2\"") }
        XCTAssertEqual(first.places.version, "2026-12-20")
        XCTAssertEqual(store.etag, "\"v2\"")

        let second = try await store.refresh { etag in await calls.record(etag); return .notModified }
        XCTAssertEqual(second, first, "304 keeps what is shown")
        let sent = await calls.conditions
        XCTAssertEqual(sent, [nil, "\"v2\""], "If-None-Match carries the last ETag")

        let reopened = PlacesStore(fileURL: file, bundled: bundled)
        XCTAssertEqual(reopened.current(), first, "the last response survives a relaunch")
        XCTAssertEqual(reopened.etag, "\"v2\"")
        XCTAssertEqual(reopened.current().areas(of: "نابلس").map(\.nameAr), ["نابلس", "عصيرة الشمالية"])
    }

    func testAnUnreadableResponseNeverReplacesAGoodList() async throws {
        let file = tempFile()
        defer { try? FileManager.default.removeItem(at: file) }
        let bundled = try catalog()
        let store = PlacesStore(fileURL: file, bundled: bundled)
        do {
            try await store.refresh { _ in .modified(Data("{\"version\":\"2026-12-30\",\"source\":\"x\",\"governorates\":[]}".utf8), etag: "\"bad\"") }
            XCTFail("an empty list is refused")
        } catch {
            XCTAssertEqual(error as? PlacesStore.Failure, .unreadable)
        }
        struct Offline: Error {}
        do {
            try await store.refresh { _ in throw Offline() }
            XCTFail("a failed request is reported")
        } catch {
            XCTAssertTrue(error is Offline)
        }
        XCTAssertEqual(store.current(), bundled)
        XCTAssertNil(store.etag)
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))

        try Data("garbage".utf8).write(to: file)
        XCTAssertEqual(PlacesStore(fileURL: file, bundled: bundled).current(), bundled, "a damaged cache falls back to the snapshot")
    }

    /// تحديث للتطبيق بلقطة أحدث من آخر رد محفوظ: اللقطة تُعرض، ويُطلب بلا شرط فيُحفظ رد الخادم من جديد.
    func testANewerSnapshotWinsOverAnOlderSavedResponse() async throws {
        let file = tempFile()
        defer { try? FileManager.default.removeItem(at: file) }
        let old = try catalog(sample(version: "2026-12-11"))
        let body = try data(sample(version: "2026-12-11"))
        let saved = try await PlacesStore(fileURL: file, bundled: old).refresh { _ in .modified(body, etag: "\"v1\"") }
        XCTAssertEqual(saved.places.version, "2026-12-11")

        let newerApp = try catalog(sample(version: "2027-01-05"))
        let store = PlacesStore(fileURL: file, bundled: newerApp)
        XCTAssertEqual(store.current(), newerApp)
        XCTAssertNil(store.etag)

        store.clear()
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
        XCTAssertEqual(store.current(), newerApp)
    }

    func testTheETagHeaderAndNotModifiedAreReadFromTheGeneratedClient() {
        XCTAssertEqual(PlacesFetch.etag(in: ["ETag": "\"a\""]), "\"a\"")
        XCTAssertEqual(PlacesFetch.etag(in: ["etag": "\"b\"", "content-type": "application/json"]), "\"b\"", "HTTP/2 lowercases names")
        XCTAssertNil(PlacesFetch.etag(in: ["Content-Type": "application/json"]))
        struct Other: Error {}
        XCTAssertTrue(PlacesFetch.isNotModified(ErrorResponse.error(304, nil, nil, Other())))
        XCTAssertFalse(PlacesFetch.isNotModified(ErrorResponse.error(500, nil, nil, Other())))
        XCTAssertFalse(PlacesFetch.isNotModified(Other()))
    }

    // MARK: النصوص

    func testEveryRegionHasArabicAndEnglishText() throws {
        let catalog = repoRoot.appendingPathComponent("apps/ios/App/Resources/Localizable.xcstrings")
        let strings = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: catalog)) as? [String: Any])["strings"] as? [String: Any]
        XCTAssertEqual(Set(PlaceRegionGroup.textKeys), ["place.region.west_bank", "place.region.gaza_strip", "place.region.other"])
        for key in PlaceRegionGroup.textKeys {
            let localizations = (strings?[key] as? [String: Any])?["localizations"] as? [String: Any]
            XCTAssertNotNil(localizations?["ar"], key)
            XCTAssertNotNil(localizations?["en"], key)
        }
    }
}
