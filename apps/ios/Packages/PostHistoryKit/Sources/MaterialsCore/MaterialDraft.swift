import Foundation
import FormEngine
import PostHistoryAPI
import struct UploadCore.AccountScope

/// مسودة «مادة جديدة» (المواصفة A1): كل الخطوات محفوظة على الجهاز حتى الإرسال، بمفتاح تكرار ثابت لإنشاء المادة.
/// الملفات المختارة تتشارك البيانات، ولكل ملف مادته (الخادم يحتفظ بأصل واحد للمادة، ADR 0081) ومفتاح إنشائه الثابت.
/// لا إحداثيات ولا معرّف جهاز؛ المحافظة من القائمة والمنطقة (`city` في العقد) من مناطقها أو نصًّا (ADR 0126).
/// ولا سؤال حساسية (ADR 0126): المادة تُنشأ «لم تُحدَّد»، والمكتب يحدّدها بعد ذلك؛ إلا مسودة حُفظت قبله بجواب المراسل، فيُرسل
/// جوابه كما قاله (`statedSensitivity`).
public struct MaterialDraft: Codable, Equatable, Sendable, Identifiable {
    public struct PickedFile: Codable, Equatable, Sendable {
        /// نسبي إلى مجلد المستندات (نسخة الأصل كما هي في مجلد الرفع).
        public var relativePath: String
        public var filename: String
        public var sizeBytes: Int64
        public var mimeType: String?
        public var isVideo: Bool
        public var durationSeconds: Double?
        /// `Idempotency-Key` لإنشاء مادة هذا الملف: يُولَّد مرة ويُحفظ مع المسودة، فإعادة الإرسال بعد انقطاع لا تنشئ مادة ثانية.
        public var createIdempotencyKey: String
        /// مادة هذا الملف إن أُنشئت ولم يدخل الملف الطابور بعد؛ معها لا يُعاد الإنشاء.
        public var createdMaterialId: UUID?
        /// لاحقة العنوان (` (i/N)`) تُثبَّت عند أول محاولة إرسال لمجموعة، كي لا يتغير ترقيم ما بقي بعد فشل جزئي.
        public var titleSuffix: String?
        /// وقت التصوير كما قُرئ من بيانات الملف (`shot_at`)؛ `nil` إن لم يُعرف. لا يُقرأ من الملف موقع ولا معرّف جهاز.
        public var capturedAt: Date?

        public static func newCreateKey() -> String { "material-create-\(UUID().uuidString.lowercased())" }

        public init(relativePath: String, filename: String, sizeBytes: Int64, mimeType: String?, isVideo: Bool, durationSeconds: Double?,
                    createIdempotencyKey: String = PickedFile.newCreateKey(), createdMaterialId: UUID? = nil, titleSuffix: String? = nil,
                    capturedAt: Date? = nil) {
            self.relativePath = relativePath
            self.filename = filename
            self.sizeBytes = sizeBytes
            self.mimeType = mimeType
            self.isVideo = isVideo
            self.durationSeconds = durationSeconds
            self.createIdempotencyKey = createIdempotencyKey
            self.createdMaterialId = createdMaterialId
            self.titleSuffix = titleSuffix
            self.capturedAt = capturedAt
        }

        /// مسودات الإصدارات السابقة بلا هذه الحقول: يُولَّد المفتاح الناقص هنا (ويُحفظ عند أول حفظ للمسودة).
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            relativePath = try c.decode(String.self, forKey: .relativePath)
            filename = try c.decode(String.self, forKey: .filename)
            sizeBytes = try c.decode(Int64.self, forKey: .sizeBytes)
            mimeType = try c.decodeIfPresent(String.self, forKey: .mimeType)
            isVideo = try c.decode(Bool.self, forKey: .isVideo)
            durationSeconds = try c.decodeIfPresent(Double.self, forKey: .durationSeconds)
            createIdempotencyKey = try c.decodeIfPresent(String.self, forKey: .createIdempotencyKey) ?? PickedFile.newCreateKey()
            createdMaterialId = try c.decodeIfPresent(UUID.self, forKey: .createdMaterialId)
            titleSuffix = try c.decodeIfPresent(String.self, forKey: .titleSuffix)
            capturedAt = try c.decodeIfPresent(Date.self, forKey: .capturedAt)
        }
    }

    /// أقصى عدد ملفات في المادة الواحدة (اختيار المعرض يحدّ نفسه به).
    public static let maxFiles = 20

    public var id: UUID
    /// الملفات بترتيب اختيارها؛ لكلٍّ مادته بالبيانات المشتركة نفسها. فارغة = لم يُختر شيء بعد.
    public var files: [PickedFile]
    /// وضع النسخة الخفيفة (`ProxyChoice.rawValue`)، و«اختاره المراسل» يمنع إعادة الاقتراح فوقه.
    public var lightCopy: String?
    public var lightCopyChosenByReporter: Bool
    public var title: String
    public var materialTypes: Set<MaterialType>
    /// الاسم العربي لمحافظة من القائمة (`PlaceCatalog`).
    public var governorate: String
    /// «المنطقة»: الاسم العربي لمنطقة من مناطق المحافظة، أو ما كتبه المراسل حين لم يجدها.
    public var city: String
    public var priority: Priority?
    /// جواب الحساسية كما قاله المراسل في مسودة حُفظت قبل ADR 0126 (قرار المنسّق 2026-12-11): يُرسل كما هو، «نعم» بأعلامها و«لا»
    /// الأعلام الثلاثة `false`، فهو إقرار المراسل الفعلي، وإسقاط «نعم» يُضيع ما يحمي المادة. لا تكتبه الشاشة، ويُحفظ مع المسودة
    /// فلا يضيع بحفظها أثناء الإرسال. `nil` لكل مسودة بلا جواب مسجَّل: لا يُرسل `sensitivity` («لم تُحدَّد»).
    public private(set) var statedSensitivity: Sensitivity?
    public var displayMode: DisplayName.Mode?
    public var pseudonym: String
    public var formVersion: Int?
    public var dynamicValues: [String: FormValue]
    /// وسوم المضمون بترتيب إدخالها، بلا تكرار، وكلٌّ صالح بقاعدة العقد (`MaterialTagRules`). إلزامية في الواجهة لا في العقد (ADR 0086).
    public var tags: [String]
    /// تاريخ التصوير مصحَّحًا من «المزيد» لكل الملفات؛ بلا تصحيح يُرسل لكل ملف ما قُرئ منه.
    public var shotAtOverride: Date?
    /// الخطوة في تدفق الخطوات الأربع القديم؛ تبقى لقراءة المسودات القديمة، وشاشة الإرسال الواحدة لا تستعملها (ADR 0088).
    public var step: Int
    /// مفتاح إنشاء المسودة القديمة ذات الملف الواحد: يرثه ذلك الملف عند الترحيل. الجديدة تستعمل مفتاح كل ملف.
    public var createIdempotencyKey: String
    public var createdMaterialId: UUID?
    public var updatedAt: Date
    /// الحساب صاحب المسودة بمعرّفه المحلي المعتم (`LocalAccounts`، ADR 0093 وADR 0113): تُعرض له وحده. `nil` لمسودة كتبها
    /// بناء سابق، فتُعرض للحساب الوحيد الذي دخل على الجهاز وإلا لا لأحد، بقاعدة سجلات الرفع نفسها.
    public var owner: UUID?

    public init(id: UUID = UUID(), now: Date = Date()) {
        self.id = id
        files = []
        lightCopy = nil
        lightCopyChosenByReporter = false
        title = ""
        materialTypes = []
        governorate = ""
        city = ""
        priority = nil
        statedSensitivity = nil
        displayMode = nil
        pseudonym = ""
        formVersion = nil
        dynamicValues = [:]
        tags = []
        shotAtOverride = nil
        step = 1
        createIdempotencyKey = "material-create-\(id.uuidString.lowercased())"
        createdMaterialId = nil
        updatedAt = now
        owner = nil
    }

    /// مجموع أحجام الملفات المختارة (للمراجعة).
    public var totalSizeBytes: Int64 { files.reduce(0) { $0 + $1.sizeBytes } }

    public var videoCount: Int { files.filter(\.isVideo).count }

    /// لاحقة الملف في موضعه `index` (من 0): المثبَّتة إن وُجدت، وإلا المحسوبة من حجم المجموعة.
    public func titleSuffix(at index: Int) -> String {
        files[index].titleSuffix ?? DraftValidator.titleSuffix(position: index + 1, of: files.count)
    }

    /// عنوان مادة الملف في الموضع `index`.
    public func materialTitle(at index: Int) -> String {
        title.trimmingCharacters(in: .whitespacesAndNewlines) + titleSuffix(at: index)
    }

    /// يثبّت لاحقة كل ملف لم تُثبَّت بعد (عند أول محاولة إرسال) إن كانت المجموعة أكثر من ملف.
    public mutating func pinTitleSuffixes() {
        guard files.count > 1 else { return }
        for i in files.indices where files[i].titleSuffix == nil {
            files[i].titleSuffix = DraftValidator.titleSuffix(position: i + 1, of: files.count)
        }
    }

    /// مدة أطول فيديو في المجموعة؛ عليها يُبنى اقتراح النسخة الخفيفة لكل الفيديوهات. `nil` إن لم يكن فيها فيديو.
    public var longestVideoSeconds: Double? {
        let durations = files.filter(\.isVideo).map { $0.durationSeconds ?? 0 }
        return durations.max()
    }

    /// هل أدخل المراسل شيئًا يضيع بإغلاق الورقة: ملف مختار أو أي حقل مكتوب أو مجاب. يمنع الإغلاق بالسحب ويستدعي سؤال التأكيد.
    public var hasInput: Bool {
        if !files.isEmpty { return true }
        if !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return true }
        if !governorate.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return true }
        if !city.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return true }
        if !pseudonym.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return true }
        if !materialTypes.isEmpty || priority != nil || displayMode != nil { return true }
        if !tags.isEmpty || shotAtOverride != nil || statedSensitivity != nil { return true }
        return dynamicValues.contains { !$0.value.isEmpty }
    }

    // المسودات المحفوظة قبل دعم عدة ملفات تحمل مفتاح `file` (ملف واحد)؛ تُقرأ وتصير مصفوفة بعنصر واحد.
    // الكتابة دائمًا بمفتاح `files`. باقي الحقول بالترميز المركّب نفسه فلا تتغير صيغتها.
    private struct LegacyKey: CodingKey {
        var stringValue: String
        var intValue: Int? { nil }
        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { return nil }
        static let file = LegacyKey(stringValue: "file")!
        // جواب الحساسية قبل ADR 0126: السؤال الواحد (`no`/`yes`) والأسئلة الثلاثة.
        static let sensitivityAnswer = LegacyKey(stringValue: "sensitivityAnswer")!
        static let minors = LegacyKey(stringValue: "minors")!
        static let injured = LegacyKey(stringValue: "injured")!
        static let graphic = LegacyKey(stringValue: "graphic")!
    }

    /// جواب المراسل كما حفظته مسودة قبل ADR 0126:
    /// - «لا» (`sensitivityAnswer: no`): الأعلام الثلاثة `false`، كما كان يُرسل.
    /// - «نعم»: الأعلام كما أجاب عنها؛ وما لم يُجب عنه بعد «نعم» يُرسل `true`: المراسل قال إن المواد تتضمن واحدًا منها ولم ينفِ هذا،
    ///   فلا يُرسل نفيٌ لم يقله (الحذر بالحجب والمسار المحلي أسلم من إغفال).
    /// - مسودة الخطوات الأربع بلا السؤال الواحد: الثلاثة كما أُجيبت إن أُجيب عنها كلها «لا»، وإلا «نعم» بالقاعدة نفسها (كما كانت
    ///   تُستنتج: الجواب الجزئي يبقي السؤال مفتوحًا). بلا أي جواب: `nil`.
    static func legacySensitivity(answer: String?, minors: Bool?, injured: Bool?, graphic: Bool?) -> Sensitivity? {
        let flags = [minors, injured, graphic]
        switch answer {
        case "no":
            return Sensitivity(minors: false, injured: false, graphic: false)
        case "yes":
            break
        default:
            if flags.allSatisfy({ $0 == nil }) { return nil }
        }
        return Sensitivity(minors: minors ?? true, injured: injured ?? true, graphic: graphic ?? true)
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(UUID.self, forKey: .id)
        let draftKey = try c.decode(String.self, forKey: .createIdempotencyKey)
        let draftMaterial = try c.decodeIfPresent(UUID.self, forKey: .createdMaterialId)
        if let current = try c.decodeIfPresent([PickedFile].self, forKey: .files) {
            files = current
        } else {
            // مسودة قديمة بملف واحد: يرث ملفها مفتاح المسودة ومادتها المنشأة، فتبقى إعادة المحاولة بلا تكرار.
            let legacy = try decoder.container(keyedBy: LegacyKey.self)
            files = try legacy.decodeIfPresent(PickedFile.self, forKey: .file).map { old in
                var migrated = old
                migrated.createIdempotencyKey = draftKey
                migrated.createdMaterialId = draftMaterial
                return [migrated]
            } ?? []
        }
        lightCopy = try c.decodeIfPresent(String.self, forKey: .lightCopy)
        lightCopyChosenByReporter = try c.decode(Bool.self, forKey: .lightCopyChosenByReporter)
        title = try c.decode(String.self, forKey: .title)
        materialTypes = try c.decode(Set<MaterialType>.self, forKey: .materialTypes)
        governorate = try c.decode(String.self, forKey: .governorate)
        city = try c.decode(String.self, forKey: .city)
        priority = try c.decodeIfPresent(Priority.self, forKey: .priority)
        // مسودات ما قبل ADR 0126 تحمل جواب سؤال الحساسية (`sensitivityAnswer` و`minors` و`injured` و`graphic`): يصير جوابها
        // `statedSensitivity` ويُرسل كما قاله المراسل؛ وما حُفظ بعده يحمل `statedSensitivity` نفسه. ومسودات ما قبل شاشة الإرسال
        // الواحدة بلا وسوم ولا تاريخ مصحَّح.
        if let stated = try c.decodeIfPresent(Sensitivity.self, forKey: .statedSensitivity) {
            statedSensitivity = stated
        } else {
            let legacy = try decoder.container(keyedBy: LegacyKey.self)
            statedSensitivity = Self.legacySensitivity(answer: try legacy.decodeIfPresent(String.self, forKey: .sensitivityAnswer),
                                                       minors: try legacy.decodeIfPresent(Bool.self, forKey: .minors),
                                                       injured: try legacy.decodeIfPresent(Bool.self, forKey: .injured),
                                                       graphic: try legacy.decodeIfPresent(Bool.self, forKey: .graphic))
        }
        displayMode = try c.decodeIfPresent(DisplayName.Mode.self, forKey: .displayMode)
        pseudonym = try c.decode(String.self, forKey: .pseudonym)
        formVersion = try c.decodeIfPresent(Int.self, forKey: .formVersion)
        dynamicValues = try c.decode([String: FormValue].self, forKey: .dynamicValues)
        tags = try c.decodeIfPresent([String].self, forKey: .tags) ?? []
        shotAtOverride = try c.decodeIfPresent(Date.self, forKey: .shotAtOverride)
        step = try c.decode(Int.self, forKey: .step)
        createIdempotencyKey = draftKey
        createdMaterialId = draftMaterial
        updatedAt = try c.decode(Date.self, forKey: .updatedAt)
        owner = try c.decodeIfPresent(UUID.self, forKey: .owner)
    }
}

extension AccountScope {
    /// مسودات الحساب الداخل وحده (ADR 0113، متابعة ADR 0093): مسودة حساب آخر لا يظهر منها عنوان ولا ملف ولا عدد.
    public func visible(_ drafts: [MaterialDraft]) -> [MaterialDraft] {
        drafts.filter { owns($0.owner) }
    }
}

/// تحقق الخطوتين الأولى والثانية (العقد والخطة). النموذج الديناميكي يتحقق منه `FormValidator` المشترك.
public enum DraftValidator {
    public enum Issue: String, CaseIterable, Sendable {
        case fileMissing, titleLength, typeMissing, governorateMissing, cityMissing, priorityMissing
        /// محافظة ليست من القائمة (مكتوبة قبل ADR 0126 أو محفوظة من بناء سابق): الخادم يرفضها (`422`)، فتُختار من القائمة.
        case governorateNotListed
        /// المنطقة أطول من حدّ `city` في العقد (64 نقطة ترميز).
        case cityTooLong
        case displayNameMissing, pseudonymMissing
        /// العنوان في حدوده لكنه لا يتسع للاحقة العدّاد ` (i/N)` حين يكون الملفات أكثر من واحد.
        case titleTooLongForSet
        /// وسم يخالف قاعدة العقد (`MaterialTag`) أو أكثر من 12 وسمًا أو تكرار. الوسوم اختيارية في العقد، فغيابها ليس نقصًا هنا؛
        /// إلزامها في واجهة v2 من `SendReadiness` (ADR 0086).
        case tagsInvalid

        /// مفتاح النص في `Localizable.xcstrings`.
        public var labelKey: String { "draft.issue.\(rawValue)" }
    }

    public static let titleRange = 5...80

    /// طول العنوان بنقاط الترميز كما يعدّها الخادم (لا بوحدات UTF-16).
    public static func titleLength(_ title: String) -> Int { title.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.count }

    /// لاحقة العنوان لملف في الموضع `position` (من 1) من `count`: فارغة لملف واحد.
    /// أرقام ASCII بلا محارف تحكم خفية (لا تُخزَّن في العنوان): «2/5» تبقى مرتبة داخل النص العربي بخوارزمية الاتجاه.
    public static func titleSuffix(position: Int, of count: Int) -> String {
        guard count > 1 else { return "" }
        return " (\(position)/\(count))"
    }

    /// طول أطول لاحقة لمجموعة من `count` ملفات بنقاط الترميز (لاحقة آخر ملف).
    public static func longestSuffixLength(forFileCount count: Int) -> Int {
        titleSuffix(position: count, of: count).unicodeScalars.count
    }

    /// أقصى طول للعنوان الأساسي مع لاحقة المجموعة.
    public static func titleLimit(forFileCount count: Int) -> Int {
        titleRange.upperBound - longestSuffixLength(forFileCount: count)
    }

    public static func fileIssues(_ d: MaterialDraft) -> [Issue] { d.files.isEmpty ? [.fileMissing] : [] }

    /// `places`: القائمة المعروضة؛ بها تُفحص المحافظة (`governorateNotListed`). بلا قائمة يُفحص الشكل وحده.
    public static func fieldIssues(_ d: MaterialDraft, places: PlaceCatalog? = nil) -> [Issue] {
        var issues: [Issue] = []
        let length = titleLength(d.title)
        if !titleRange.contains(length) {
            issues.append(.titleLength)
        } else {
            // اللواحق المثبَّتة بعد فشل جزئي قد تكون أطول من المحسوبة لما بقي.
            let suffixes = d.files.indices.map { d.titleSuffix(at: $0).unicodeScalars.count }
            if let longest = suffixes.max(), length + longest > titleRange.upperBound { issues.append(.titleTooLongForSet) }
        }
        if d.materialTypes.subtracting([.unknownDefaultOpenApi]).isEmpty { issues.append(.typeMissing) }
        if d.governorate.trimmingCharacters(in: .whitespaces).isEmpty {
            issues.append(.governorateMissing)
        } else if let places, !places.isListed(governorate: d.governorate) {
            issues.append(.governorateNotListed)
        }
        let city = d.city.trimmingCharacters(in: .whitespacesAndNewlines)
        if city.isEmpty {
            issues.append(.cityMissing)
        } else if city.unicodeScalars.count > AreaText.maxLength {
            issues.append(.cityTooLong)
        }
        if d.priority == nil { issues.append(.priorityMissing) }
        switch d.displayMode {
        case nil: issues.append(.displayNameMissing)
        case .pseudonym? where d.pseudonym.trimmingCharacters(in: .whitespaces).isEmpty: issues.append(.pseudonymMissing)
        default: break
        }
        if !MaterialTagRules.isValidSet(d.tags) { issues.append(.tagsInvalid) }
        return issues
    }

    /// جسم `POST /materials` من مسودة مكتملة، أو `nil` إن بقي نقص.
    /// `title`: عنوان مادة ملف بعينه (الأساسي مع لاحقته)؛ بلا تمريره يُستعمل عنوان المسودة.
    /// `file`: ملف هذه المادة، ومنه `shot_at` إن لم يُصحَّح التاريخ في «المزيد».
    /// الوسوم تُرسل حين توجد (`tags`، ADR 0086)؛ والغائبة لا تُرسل فيبقى الجسم كما يعرفه خادم v0.
    /// و`sensitivity` جواب المراسل المحفوظ في مسودة قبل ADR 0126 وحده (`statedSensitivity`)؛ وبلا جواب مسجَّل لا يُرسل المفتاح أصلًا
    /// («لم تُحدَّد»)، ولا يُرسل «لا» الثلاثة مكان جواب لم يُسأل.
    /// المكان كما في المسودة بلا طرفين؛ والمحافظة من القائمة تفحصها شاشة الإرسال (`SendReadiness`) قبل هذا.
    public static func materialCreate(_ d: MaterialDraft, title: String? = nil, file: MaterialDraft.PickedFile? = nil,
                                      dynamicFields: [String: JSONValue]) -> MaterialCreate? {
        guard fileIssues(d).isEmpty, fieldIssues(d).isEmpty, let priority = d.priority,
              let mode = d.displayMode, let version = d.formVersion else { return nil }
        return MaterialCreate(title: title ?? d.title.trimmingCharacters(in: .whitespacesAndNewlines), materialTypes: d.materialTypes,
                              governorate: d.governorate.trimmingCharacters(in: .whitespacesAndNewlines),
                              city: d.city.trimmingCharacters(in: .whitespacesAndNewlines), shotAt: d.shotAtOverride ?? file?.capturedAt,
                              priority: priority, sensitivity: d.statedSensitivity,
                              displayName: DisplayName(mode: mode, pseudonym: mode == .pseudonym ? d.pseudonym : nil),
                              formVersion: version, dynamicFields: dynamicFields, tags: d.tags.isEmpty ? nil : Set(d.tags))
    }
}

/// إرسال المسودة: مادة لكل ملف بالبيانات المشتركة، بالترتيب، وكلٌّ بمفتاحه الثابت. ما أُدخل الطابور يُسقَط من المسودة،
/// وعند الفشل يرجع ما بقي (ومعه مادة الملف الذي أُنشئت مادته ولم يُدخل) فلا يُنشأ شيء ولا يُدخل مرتين.
///
/// ولا مرتين حتى لو أُنهي التطبيق في أي لحظة (ADR 0113، كما في أندرويد `MaterialBatch`): المسودة تُحفظ بـ `persist` في كل خطوة،
/// والترتيب هو الضمان:
/// 1. قبل أول طلب: كل الملفات بلواحقها المثبَّتة ومفاتيحها.
/// 2. بعد إنشاء مادة الملف وقبل إدخاله: الملف ومعه `createdMaterialId`، فلا تُنشأ ثانية.
/// 3. بعد إدخاله الطابور: ما بقي بدونه، فلا يُدخل ثانية.
/// وفشل الحفظ يوقف الإرسال كفشل الطلب.
public enum DraftSubmission {
    public enum Failure: Error, Equatable { case incomplete }

    public struct Outcome {
        /// المسودة بعد الإرسال: بلا الملفات التي دخلت الطابور.
        public var draft: MaterialDraft
        /// أول خطأ؛ `nil` إن اكتمل الإرسال وصارت `draft.files` فارغة.
        public var error: Error?
        public var enqueuedCount: Int
    }

    /// `create(key, body)` تعيد معرّف المادة؛ `enqueue(file, materialId, body)` تُدخل الملف أصلًا لتلك المادة؛ `persist(draft)` تحفظ
    /// المسودة كما هي الآن (وبلا ملفات: انتهت).
    @MainActor
    public static func run(_ input: MaterialDraft, dynamicFields: [String: JSONValue],
                           create: (String, MaterialCreate) async throws -> UUID,
                           enqueue: (MaterialDraft.PickedFile, UUID, MaterialCreate) async throws -> Void,
                           persist: (MaterialDraft) throws -> Void = { _ in }) async -> Outcome {
        var draft = input
        draft.pinTitleSuffixes()
        var enqueued = 0
        do { try persist(draft) } catch { return Outcome(draft: draft, error: error, enqueuedCount: 0) }
        while let file = draft.files.first {
            let title = draft.materialTitle(at: 0)
            guard let body = DraftValidator.materialCreate(draft, title: title, file: file, dynamicFields: dynamicFields) else {
                return Outcome(draft: draft, error: Failure.incomplete, enqueuedCount: enqueued)
            }
            do {
                let materialId: UUID
                if let existing = file.createdMaterialId {
                    materialId = existing
                } else {
                    materialId = try await create(file.createIdempotencyKey, body)
                    draft.files[0].createdMaterialId = materialId
                    try persist(draft)
                }
                try await enqueue(draft.files[0], materialId, body)
                draft.files.removeFirst()
                enqueued += 1
                try persist(draft)
            } catch {
                return Outcome(draft: draft, error: error, enqueuedCount: enqueued)
            }
        }
        return Outcome(draft: draft, error: nil, enqueuedCount: enqueued)
    }
}

/// المسودات على القرص: ملف JSON لكل مسودة بحماية الملف الكاملة، خارج النسخ الاحتياطي، ويمحوها المسح الطارئ مع مجلدها.
public final class FileDraftStore: @unchecked Sendable {
    public let directory: URL
    private let lock = NSLock()
    private let encoder: JSONEncoder = { let e = JSONEncoder(); e.outputFormatting = [.sortedKeys]; return e }()
    private let decoder = JSONDecoder()
    private let readData: @Sendable (URL) throws -> Data

    /// `readData` يُستبدل في الاختبار وحده (ملف محمي لا يُقرأ والهاتف مقفل).
    public init(directory: URL, readData: @escaping @Sendable (URL) throws -> Data = { try Data(contentsOf: $0) }) throws {
        self.directory = directory
        self.readData = readData
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var url = directory
        try? url.setResourceValues(values)
    }

    private func url(_ id: UUID) -> URL { directory.appendingPathComponent("\(id.uuidString.lowercased()).json") }

    public func save(_ draft: MaterialDraft) throws {
        let data = try encoder.encode(draft)
        #if canImport(Darwin) && !os(macOS)
        let options: Data.WritingOptions = [.atomic, .completeFileProtection]
        #else
        let options: Data.WritingOptions = [.atomic]
        #endif
        try lock.withLock { try data.write(to: url(draft.id), options: options) }
    }

    public func loadAll() -> [MaterialDraft] {
        lock.withLock {
            let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
            return files.filter { $0.pathExtension == "json" }
                .compactMap { url in (try? readData(url)).flatMap { try? decoder.decode(MaterialDraft.self, from: $0) } }
                .sorted { $0.updatedAt > $1.updatedAt }
        }
    }

    /// كل المسودات، أو `nil` إن تعذّرت قراءة ملف منها (محمي والهاتف مقفل في إطلاق خلفي): القارئ يُبقي آخر حالة جيدة في الذاكرة
    /// بدل قائمة ناقصة، كما في الإرسالات. مجلد غائب (بعد المسح) قائمة فارغة صادقة، وملف قُرئ ولم يُفهم يُتجاوز كما في `loadAll`.
    public func loadAllIfReadable() -> [MaterialDraft]? {
        lock.withLock {
            guard FileManager.default.fileExists(atPath: directory.path) else { return [] }
            guard let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) else { return nil }
            var drafts: [MaterialDraft] = []
            for url in files where url.pathExtension == "json" {
                guard let data = try? readData(url) else { return nil }
                if let draft = try? decoder.decode(MaterialDraft.self, from: data) { drafts.append(draft) }
            }
            return drafts.sorted { $0.updatedAt > $1.updatedAt }
        }
    }

    public func delete(_ id: UUID) {
        lock.withLock { _ = try? FileManager.default.removeItem(at: url(id)) }
    }
}
