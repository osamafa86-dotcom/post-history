import Foundation
import PostHistoryAPI

// الرئيسية مكتبة مرئية لكل الأدوار (ADR 0125، قرار المالك 2026-12-10): الترويسة، ثم الرقاقات، ثم صفوف أفقية ببطاقتين كاملتين في عرض
// الشاشة: «الأحدث» و«عاجل» و«قصص مصورة» مع «الكل»، ثم المجموعات. و«الكل» في رأس كل صفّ يفتح شبكته كاملة. منطق صرف مختبر على Linux.

/// صفّ في الرئيسية: أحد الصفوف الثلاثة (مع الرقاقة «الكل»)، أو مجموعة بعنوان التغطية أو نوعها.
public struct LibraryRow: Equatable, Sendable, Identifiable {
    public enum Heading: Equatable, Sendable {
        case shelf(GalleryShelfKind)
        case section(GallerySection)
    }

    public let heading: Heading
    public let materials: [Material]

    public init(heading: Heading, materials: [Material]) {
        self.heading = heading
        self.materials = materials
    }

    /// ثابت بين التحديثات، وهو ما يحمله رابط «الكل» إلى شبكة الصفّ.
    public var id: String {
        switch heading {
        case .shelf(let kind): return "shelf:" + kind.rawValue
        case .section(let section): return section.id
        }
    }
}

public enum LibraryHome {
    /// بطاقتان كاملتان في عرض الشاشة لكل صفّ: (العرض − الهامشين − الفاصل) ÷ 2.
    public static let cardsPerRow = 2
    /// نسبة البطاقة، العرض ÷ الارتفاع: 4:5. بطاقة 9:16 بنصف عرض الهاتف أطول من أن يظهر صفّان في شاشة واحدة.
    public static let cardAspect: Double = 4.0 / 5.0

    /// صفوف الرئيسية بالترتيب: الصفوف الثلاثة (مع «الكل» وحدها، `MaterialGallery.shelves`)، ثم المجموعات (`MaterialGallery.sections`).
    /// الصفّ الفارغ لا يظهر.
    public static func rows(_ items: [Material], grouping: GalleryGrouping, filter: GalleryFilter = GalleryFilter(),
                            kind: (Material) -> MediaKind, now: Date = Date(), calendar: Calendar = .current) -> [LibraryRow] {
        let shelves = MaterialGallery.shelves(items, filter: filter, kind: kind, now: now, calendar: calendar)
            .map { LibraryRow(heading: .shelf($0.kind), materials: $0.materials) }
        let sections = MaterialGallery.sections(items, grouping: grouping, filter: filter, kind: kind, now: now, calendar: calendar)
            .map { LibraryRow(heading: .section($0), materials: $0.materials) }
        return shelves + sections
    }

    /// صفّ واحد بمعرّفه، لشبكة «الكل»، بالتجميع والفلتر اللذين فُتح بهما.
    public static func row(id: String, in items: [Material], grouping: GalleryGrouping, filter: GalleryFilter = GalleryFilter(),
                           kind: (Material) -> MediaKind, now: Date = Date(), calendar: Calendar = .current) -> LibraryRow? {
        rows(items, grouping: grouping, filter: filter, kind: kind, now: now, calendar: calendar).first { $0.id == id }
    }

    /// مفاتيح العنوانين في الكتالوج (`TextKeys.all`).
    public static var textKeys: [String] { ["materials.title", "library.title"] }

    /// ما فوق المكتبة لكل حساب.
    public struct Header: Equatable, Sendable {
        /// زرّ «إرسال من الميدان» والمسودات: للمراسل وحده.
        public let showsSend: Bool
        /// عنوان المكتبة: «موادي» للمراسل، و«المكتبة» لغيره.
        public let titleKey: String
    }

    /// المراسل يرى زرّ الإرسال ومسوداته وعنوانه «موادي»؛ وغيره «المكتبة» بلا زرّ ولا ملاحظة كبيرة (سطرها في الإعدادات). قبل أن تُعرف
    /// الأدوار (`nil`) كما في `AppModel.canSend`: الإرسال معروض، والخادم يرفض بالرمز.
    public static func header(_ access: SendAccess?) -> Header {
        let canSend = access?.canSend ?? true
        return Header(showsSend: canSend, titleKey: canSend ? "materials.title" : "library.title")
    }
}

/// لمسة بطاقة في المكتبة تفتح المادة وتشغّلها من اللمسة الأولى (ADR 0125).
public enum LibraryTap {
    /// الفيديو يعمل فورًا في التفاصيل وبالصوت، لأن المراسل لمسه. الصورة تظهر فورًا في التفاصيل كما كانت. والحسّاسة لا تُشغَّل: تبقى
    /// تحت غطائها حتى يكشفها بلمسة صريحة (CLAUDE.md §5). وما لا ملف له بعد يفتح التفاصيل كما اليوم.
    public static func autoplays(_ m: Material, kind: MediaKind, source: PlaybackSource) -> Bool {
        kind == .video && source != .unavailable && !PlaybackSourcePolicy.conceals(m, revealed: false)
    }
}
