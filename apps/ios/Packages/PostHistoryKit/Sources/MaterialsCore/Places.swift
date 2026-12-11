import Foundation
import PostHistoryAPI

/// قائمة الأماكن المرجعية (ADR 0126): المحافظات الست عشرة ومناطق كلٍّ منها (المدن والبلدات والقرى والمخيمات)، كما في
/// `contracts/places/palestine.json` وكما يعيدها `GET /places`. يختار المراسل المحافظة من القائمة ثم المنطقة من مناطقها، أو يكتب
/// المنطقة نصًّا إن لم يجدها (القائمة قد تُغفل تجمّعًا صغيرًا، ولا يُمنع إرسال لذلك).
/// المحفوظ في المادة الاسم العربي للمحافظة (`governorate`)، والاسم العربي للمنطقة أو ما كتبه المراسل (`city`؛ اسم الحقل في العقد
/// باقٍ ومعناه «المنطقة»). لا إحداثيات هنا.
public struct PlaceCatalog: Equatable, Sendable {
    public let places: Places
    /// موضع كل محافظة باسمها العربي.
    private let positions: [String: Int]

    /// قائمة بلا محافظات، أو بمحافظة بلا اسم أو باسم مكرَّر، لا تُقبل: لا تحلّ محلّ قائمة صالحة.
    public init?(places: Places) {
        guard !places.governorates.isEmpty else { return nil }
        var positions: [String: Int] = [:]
        for (index, governorate) in places.governorates.enumerated() {
            guard !governorate.nameAr.isEmpty, positions[governorate.nameAr] == nil else { return nil }
            positions[governorate.nameAr] = index
        }
        self.places = places
        self.positions = positions
    }

    /// جسم `GET /places` أو اللقطة المضمّنة كما هما.
    public init?(data: Data) {
        guard let places = try? CodableHelper().jsonDecoder.decode(Places.self, from: data) else { return nil }
        self.init(places: places)
    }

    public var governorates: [PlaceGovernorate] { places.governorates }

    /// إصدار هذه القائمة ليس أقدم من تلك (`version` في العقد تاريخ «YYYY-MM-DD» نصًّا، فيُقارن حرفيًا).
    public func isNotOlder(than other: PlaceCatalog) -> Bool { places.version >= other.places.version }

    /// المحافظة باسمها العربي كما يُحفظ (مطابقة تامة: هذا ما يقبله الخادم).
    public func governorate(named name: String) -> PlaceGovernorate? {
        positions[name].map { places.governorates[$0] }
    }

    public func isListed(governorate name: String) -> Bool { positions[name] != nil }

    /// مناطق المحافظة بترتيب القائمة (بالاسم العربي)؛ لا شيء لمحافظة ليست فيها.
    public func areas(of governorate: String) -> [PlaceArea] {
        self.governorate(named: governorate)?.areas ?? []
    }

    /// المنطقة باسمها العربي في محافظتها؛ `nil` لما كتبه المراسل نصًّا.
    public func area(named name: String, in governorate: String) -> PlaceArea? {
        areas(of: governorate).first { $0.nameAr == name }
    }

    /// البحث في مناطق المحافظة المختارة وحدها (`PlaceSearch`).
    public func search(_ query: String, in governorate: String) -> [PlaceArea] {
        PlaceSearch.match(query, in: areas(of: governorate))
    }

    /// المحافظات مجمّعة بإقليمها بترتيب أول ظهور في القائمة (الضفة الغربية ثم قطاع غزة)، ولكلٍّ مفتاح عنوانه.
    public var regions: [PlaceRegionGroup] {
        var groups: [PlaceRegionGroup] = []
        for governorate in places.governorates {
            let key = PlaceRegionGroup.textKey(governorate.region)
            if let last = groups.indices.last, groups[last].textKey == key {
                groups[last].governorates.append(governorate)
            } else {
                groups.append(PlaceRegionGroup(textKey: key, governorates: [governorate]))
            }
        }
        return groups
    }

    /// المكان كما يُعرض بلغة الواجهة: الاسم الإنجليزي لما في القائمة حين لا تكون الواجهة عربية، وإلا المحفوظ كما هو
    /// (وما كتبه المراسل نصًّا يبقى كما كتبه).
    public func display(governorate: String, city: String, languageCode: String?) -> (governorate: String, city: String) {
        guard let code = languageCode, code != "ar", let listed = self.governorate(named: governorate) else { return (governorate, city) }
        let area = listed.areas.first { $0.nameAr == city }
        return (listed.nameEn, area?.nameEn ?? city)
    }
}

/// محافظات إقليم واحد في منتقي المحافظة.
public struct PlaceRegionGroup: Equatable, Sendable, Identifiable {
    /// مفتاح عنوان الإقليم في `Localizable.xcstrings` (`place.region.<الإقليم>`).
    public var textKey: String
    public var governorates: [PlaceGovernorate]
    public var id: String { textKey }

    /// كل إقليم في العقد؛ وما لا يعرفه هذا الإصدار له مفتاحه، فلا يظهر مفتاح خام.
    public static func textKey(_ region: PlaceGovernorate.Region) -> String {
        region == .unknownDefaultOpenApi ? "place.region.other" : "place.region." + region.rawValue
    }

    public static var textKeys: [String] { PlaceGovernorate.Region.allCases.map(textKey) }
}

extension PlaceCatalog {
    /// اسم اللقطة المضمّنة في `MaterialsCore` (تولّدها `apps/ios/scripts/generate-places.sh` من العقد كما هو، ويفحص
    /// `PlacesSnapshotTests` أنها لم تبتعد عنه).
    public static let snapshotResource = "palestine-places"

    /// ملف اللقطة في حزمة موارد `MaterialsCore`.
    public static var snapshotURL: URL? { Bundle.module.url(forResource: snapshotResource, withExtension: "json") }

    /// اللقطة المضمّنة في التطبيق: أول تشغيل بلا شبكة يختار من القائمة، ثم `GET /places` يحدّثها (`PlacesStore`).
    public static let bundled: PlaceCatalog = {
        guard let url = snapshotURL, let data = try? Data(contentsOf: url), let catalog = PlaceCatalog(data: data) else {
            preconditionFailure("the bundled places snapshot is missing or does not decode")
        }
        return catalog
    }()
}

/// البحث في مناطق محافظة بالمطابقة العربية المطويّة (`ArabicFold`)، بالاسمين العربي والإنجليزي: ما يبدأ بالمكتوب أولًا، ثم ما
/// تبدأ كلمة فيه بالمكتوب (ولو بعد «ال»: «نصيرات» تجد «مخيم النصيرات»)، ثم ما يحويه. وفي كل رتبة ترتيب القائمة نفسه.
public enum PlaceSearch {
    public static func match(_ query: String, in areas: [PlaceArea]) -> [PlaceArea] {
        let q = ArabicFold.key(MaterialTagRules.normalize(query))
        guard !q.isEmpty else { return areas }
        let ranked = areas.enumerated().compactMap { index, area in rank(q, area).map { (rank: $0, index: index, area: area) } }
        return ranked.sorted { ($0.rank, $0.index) < ($1.rank, $1.index) }.map(\.area)
    }

    static func rank(_ q: String, _ area: PlaceArea) -> Int? {
        let names = [area.nameAr, area.nameEn].map(ArabicFold.key)
        if names.contains(where: { $0.hasPrefix(q) }) { return 0 }
        let words = names.flatMap { $0.split(whereSeparator: { $0 == " " || $0 == "-" }).map(String.init) }
        if words.contains(where: { $0.hasPrefix(q) || withoutArticle($0).hasPrefix(q) }) { return 1 }
        if names.contains(where: { $0.contains(q) }) { return 2 }
        return nil
    }

    /// «ال» التعريف في أول الكلمة (بعد الطيّ).
    static func withoutArticle(_ word: String) -> String {
        word.hasPrefix("\u{0627}\u{0644}") && word.count > 2 ? String(word.dropFirst(2)) : word
    }
}

/// المنطقة التي يكتبها المراسل حين لا يجدها في القائمة («غير موجودة في القائمة؟ اكتبها»): تُطبَّع كالوسوم (لا تحكم ولا اتجاه خفي،
/// ومسافة واحدة، بلا طرفين)، وطولها بحدّ `city` في العقد بنقاط الترميز.
public enum AreaText {
    public static var maxLength: Int { MaterialCreate.cityRule.maxLength ?? 64 }

    public static func normalize(_ raw: String) -> String { MaterialTagRules.normalize(raw) }

    public static func isValid(_ raw: String) -> Bool {
        let text = normalize(raw)
        return !text.isEmpty && text.unicodeScalars.count <= maxLength
    }
}

/// نتيجة `GET /places` بـ `If-None-Match`: لم تتغيّر (304)، أو جسم جديد بـ `ETag`.
public enum PlacesFetch: Equatable, Sendable {
    case notModified
    case modified(Data, etag: String?)

    /// `ETag` من ترويسات الرد أيًّا كانت حالة أحرف اسمها (HTTP/2 يرسلها صغيرة).
    public static func etag(in headers: [String: String]) -> String? {
        headers.first { $0.key.caseInsensitiveCompare("ETag") == .orderedSame }?.value
    }

    /// 304 من العميل المولَّد خطأٌ بحالته (خارج 2xx)، وهو هنا «لم تتغيّر».
    public static func isNotModified(_ error: Error) -> Bool {
        if case ErrorResponse.error(304, _, _, _) = error { return true }
        return false
    }

    /// الطلب بالعميل المولَّد: 200 جسمه كما وصل مع `ETag`، و304 «لم تتغيّر»، وما عداهما يُرمى.
    public static func request(ifNoneMatch etag: String?, configuration: PostHistoryAPIAPIConfiguration) async throws -> PlacesFetch {
        do {
            let response = try await ReferenceAPI.listPlacesWithRequestBuilder(ifNoneMatch: etag, apiConfiguration: configuration).execute()
            let data = try response.bodyData ?? CodableHelper().jsonEncoder.encode(response.body)
            return .modified(data, etag: Self.etag(in: response.header))
        } catch {
            if isNotModified(error) { return .notModified }
            throw error
        }
    }
}

/// آخر قائمة وصلت من `GET /places` مع `ETag`ها في ملف (قائمة عامة لا بيانات مراسل فيها؛ في مجلد Caches الذي يمحوه المسح الطارئ،
/// وبعده تعود اللقطة المضمّنة). المعروض: المحفوظ إن قُرئ وكان إصداره مثل اللقطة أو أحدث، وإلا اللقطة (تحديث للتطبيق أحدث من آخر رد).
public final class PlacesStore: @unchecked Sendable {
    struct Cached: Codable {
        var etag: String?
        var places: Places
    }

    public enum Failure: Error, Equatable { case unreadable }

    public let fileURL: URL
    private let bundled: PlaceCatalog
    private let lock = NSLock()
    /// المحفوظ كما قُرئ أول مرة أو كُتب آخر مرة (`nil` بلا ملف صالح).
    private var cached: (catalog: PlaceCatalog, etag: String?)?
    private var loaded = false

    public init(fileURL: URL, bundled: PlaceCatalog = .bundled) {
        self.fileURL = fileURL
        self.bundled = bundled
    }

    private func loadLocked() {
        guard !loaded else { return }
        loaded = true
        guard let data = try? Data(contentsOf: fileURL),
              let entry = try? CodableHelper().jsonDecoder.decode(Cached.self, from: data),
              let catalog = PlaceCatalog(places: entry.places) else { return }
        cached = (catalog, entry.etag)
    }

    /// المحفوظ إن كان المعروض.
    private func currentCachedLocked() -> (catalog: PlaceCatalog, etag: String?)? {
        loadLocked()
        guard let cached, cached.catalog.isNotOlder(than: bundled) else { return nil }
        return cached
    }

    /// القائمة المعروضة الآن.
    public func current() -> PlaceCatalog {
        lock.withLock { currentCachedLocked()?.catalog ?? bundled }
    }

    /// `ETag` المعروض إن كان من رد محفوظ؛ لا `ETag` للقطة المضمّنة، فأول طلب بلا شرط.
    public var etag: String? {
        lock.withLock { currentCachedLocked()?.etag }
    }

    /// يطلب بـ `If-None-Match` آخر `ETag` للمعروض: 304 يُبقيه، و200 صالح يُحفظ مع `ETag`ه الجديد ويصير المعروض (إن لم يكن أقدم من
    /// اللقطة). جسم لا يُفهم يُرمى ولا يحلّ محلّ القائمة الصالحة. يعيد المعروض بعد الطلب.
    @discardableResult
    public func refresh(_ fetch: @Sendable (_ ifNoneMatch: String?) async throws -> PlacesFetch) async throws -> PlaceCatalog {
        switch try await fetch(etag) {
        case .notModified:
            return current()
        case .modified(let data, let etag):
            guard let catalog = PlaceCatalog(data: data) else { throw Failure.unreadable }
            let encoded = try CodableHelper().jsonEncoder.encode(Cached(etag: etag, places: catalog.places))
            try lock.withLock {
                try encoded.write(to: fileURL, options: .atomic)
                var url = fileURL
                var values = URLResourceValues()
                values.isExcludedFromBackup = true
                try? url.setResourceValues(values)
                cached = (catalog, etag)
                loaded = true
            }
            return current()
        }
    }

    /// المسح: يعود المعروض إلى اللقطة.
    public func clear() {
        lock.withLock {
            _ = try? FileManager.default.removeItem(at: fileURL)
            cached = nil
            loaded = true
        }
    }
}
