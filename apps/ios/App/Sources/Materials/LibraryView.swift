import MaterialsCore
import PostHistoryAPI
import SwiftUI
import UploadCore

/// رابط «الكل» في رأس صفّ: معرّف الصفّ، والفلتر والتجميع اللذان رآه بهما، فتُبنى شبكته بالمواد نفسها.
struct LibrarySection: Hashable {
    let rowId: String
    let filter: GalleryFilter
    let grouping: GalleryGrouping
}

/// أصول المواد التي ما زالت نسخها على الهاتف (قراءة سجلات الطابور وحدها)، بقاعدة `LocalOriginals.find`. السجلات تُفهرس بالمادة مرة
/// واحدة، فلا يتكرر المرور عليها لكل مادة مع كل حدث تقدّم في الطابور.
@MainActor
func libraryLocalOriginals(_ items: [PostHistoryAPI.Material], queue: UploadQueueModel) -> [UUID: LocalOriginal] {
    let byMaterial = Dictionary(grouping: queue.records.filter { $0.kind == .original }, by: \.materialId)
    let copies = queue.localCopies
    var out: [UUID: LocalOriginal] = [:]
    for m in items {
        guard let records = byMaterial[m.id] else { continue }
        if let found = LocalOriginals.find(for: m, in: records, hasLocalCopy: { copies.contains($0.id) }) { out[m.id] = found }
    }
    return out
}

/// المكتبة في الرئيسية لكل الأدوار (ADR 0125؛ قبله «موادي» شاشة مستقلة، ADR 0089): عنوانها («موادي» للمراسل و«المكتبة» لغيره)
/// وزرّ «العرض والتصفية»، والرقاقات، ثم صفوف أفقية ببطاقتين كاملتين في عرض الشاشة: «الأحدث» و«عاجل» و«قصص مصورة» مع «الكل»، ثم
/// المجموعات. في رأس كل صفّ عدده و«الكل» إلى شبكته. لمسة البطاقة تشغّل المادة (`HomeRoute.play`، `LibraryTap`). والصفحات تُحمَّل عند
/// بلوغ آخر الصفوف. بلا حاوية خاصة: عناصره تدخل مكدّس الرئيسية الكسول نفسه، فلا يُبنى صفّ قبل أن يقترب من الشاشة؛ والفلتر وورقته
/// والاستطلاع في الرئيسية.
struct LibraryContent: View {
    @EnvironmentObject private var model: MyMaterialsModel
    @EnvironmentObject private var queue: UploadQueueModel
    /// عنوان المكتبة وزرّ الإرسال لهذا الحساب (`LibraryHome.header`).
    let header: LibraryHome.Header
    let grouping: GalleryGrouping
    @Binding var filter: GalleryFilter
    @Binding var showOptions: Bool
    var onSend: () -> Void = {}

    var body: some View {
        let locals = libraryLocalOriginals(model.items, queue: queue)
        let kind: (PostHistoryAPI.Material) -> MediaKind = { m in MaterialMedia.kind(of: m, localMimeType: locals[m.id]?.mimeType) }
        let rows = LibraryHome.rows(model.items, grouping: grouping, filter: filter, kind: kind)
        titleBar
        VLFilterChips(groupLabel: "gallery.quick.label", options: GalleryQuickFilter.allCases.map { quick in
            (value: quick, label: Text(key: quick.textKey))
        }, selection: $filter.quick, wraps: false)
        notes
        if rows.isEmpty { empty }
        ForEach(rows) { row in
            LibraryRowView(row: row, grouping: grouping, locals: locals,
                           section: LibrarySection(rowId: row.id, filter: filter, grouping: grouping))
        }
        if !model.reachedEnd, !model.items.isEmpty {
            // آخر الصفوف: الصفحة التالية بالمؤشر القائم (`MaterialsFeed.loadMore`)؛ ومع فلتر يخفي ما حُمّل تُتابع الصفحات. الطلب في
            // مهمة يملكها النموذج، فلا يلغيه اختفاء هذا الصف؛ والمفتاح تقدّم الصفحات وحده.
            ProgressView()
                .frame(maxWidth: .infinity, minHeight: VL.Size.touchMin)
                .task(id: model.pages) {
                    guard !Task.isCancelled else { return }
                    model.loadMoreIfNeeded()
                }
            if model.failed {
                Button("materials.loadMore") { model.loadMoreIfNeeded(retry: true) }.buttonStyle(.vlGhost)
            }
        }
    }

    private var titleBar: some View {
        HStack(alignment: .center, spacing: VL.Space.s3) {
            Text(key: header.titleKey).vlText(.title).foregroundStyle(Color.vl.textPrimary).accessibilityAddTraits(.isHeader)
            Spacer(minLength: VL.Space.s3)
            VLIconButton(systemImage: "slider.horizontal.3", label: "gallery.options", badge: filter.sheetCount,
                         badgeValue: Text("gallery.options.active \(filter.sheetCount)")) { showOptions = true }
        }
    }

    @ViewBuilder private var notes: some View {
        if model.failed, let updated = model.lastUpdated {
            VLNote(tone: .warn, systemImage: "clock.arrow.circlepath",
                   text: Text("materials.stale \(VLFormat.time(updated))"), actionKey: "materials.refresh") {
                Task { await model.refresh() }
            }
        }
        if model.failed, model.lastUpdated == nil {
            VLNote(tone: .warn, systemImage: "wifi.slash", text: Text("materials.loadFailed"))
        }
    }

    /// 07b: مراسل بلا مواد يرى ما سيظهر هنا وزرّ الإرسال؛ وحساب غير مراسل بلا مواد يرى أن المكتبة فارغة، بلا ملاحظة «لا يرفع». ومع
    /// فلتر لا يطابق شيئًا يُقال ذلك ويُعرض مسحه، لكن بعد أن ينتهي التحميل وتُجلب كل الصفحات (أو يتعذّر الجلب).
    @ViewBuilder private var empty: some View {
        if model.loading || model.loadingMore {
            EmptyView()
        } else if model.items.isEmpty {
            if !model.failed {
                if header.showsSend {
                    VLEmptyState(title: "mine.empty.title", message: "mine.empty") {
                        Button("home.send", action: onSend).buttonStyle(.vlPrimary)
                    }
                } else {
                    VLEmptyState(title: "library.empty.title", message: "library.empty")
                }
            }
        } else if model.reachedEnd || model.failed {
            VLEmptyState(title: "gallery.filtered.empty", message: "gallery.filtered.hint") {
                Button("gallery.clear") { filter = GalleryFilter() }.buttonStyle(.vlOutline)
            }
        }
    }
}

/// صفّ أفقي: العنوان وسطره (العدد) و«الكل ‹» إلى شبكته، ثم بطاقتان كاملتان في عرض الشاشة تتمرّران جانبيًا وتستقرّان على حافة بطاقة،
/// فلا بطاقة ثالثة مقصوصة عند السكون. البطاقة 4:5 وعنوانها سطران والحالات الثلاث مختصرة (ADR 0125).
struct LibraryRowView: View {
    let row: LibraryRow
    let grouping: GalleryGrouping
    let locals: [UUID: LocalOriginal]
    let section: LibrarySection
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        VStack(alignment: .leading, spacing: VL.Space.s3) {
            HStack(alignment: .firstTextBaseline, spacing: VL.Space.s3) {
                VStack(alignment: .leading, spacing: VL.Space.s1) {
                    LibraryRowTitle(row: row, grouping: grouping).vlText(.headline).foregroundStyle(Color.vl.textPrimary)
                        .lineLimit(2)
                        .accessibilityAddTraits(.isHeader)
                    LibraryRowSubtitle(row: row, grouping: grouping).vlText(.caption).foregroundStyle(Color.vl.textSecondary)
                }
                Spacer(minLength: VL.Space.s3)
                NavigationLink(value: HomeRoute.section(section)) {
                    HStack(spacing: VL.Space.s1) {
                        Text("library.seeAll")
                        Image(systemName: "chevron.forward").imageScale(.small).accessibilityHidden(true)
                    }
                    .vlText(.label)
                    .foregroundStyle(Color.vl.textBrand)
                    .frame(minHeight: VL.Size.touchMin)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("library.seeAll") + Text("list.separator") + LibraryRowTitle.text(row: row, grouping: grouping))
            }
            ScrollView(.horizontal) {
                LazyHStack(alignment: .top, spacing: VL.Space.s4) {
                    ForEach(row.materials, id: \.id) { m in
                        NavigationLink(value: HomeRoute.play(m.id)) {
                            GalleryCell(material: m, local: locals[m.id], showsTitle: true,
                                        aspect: LibraryHome.cardAspect, compactStates: true)
                        }
                        .buttonStyle(.plain)
                        .containerRelativeFrame(.horizontal, count: perScreen, spacing: VL.Space.s4)
                    }
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.viewAligned)
            .scrollIndicators(.hidden)
        }
    }

    /// بطاقتان كاملتان في عرض الشاشة؛ وبخط «إمكانية الوصول» بطاقة واحدة فلا تختنق الكلمات.
    private var perScreen: Int { dynamicTypeSize.isAccessibilitySize ? 1 : LibraryHome.cardsPerRow }
}

/// عنوان الصفّ: «الأحدث» و«عاجل» و«قصص مصورة»، أو عنوان التغطية، أو نوعها.
struct LibraryRowTitle: View {
    let row: LibraryRow
    let grouping: GalleryGrouping
    var body: some View { Self.text(row: row, grouping: grouping) }

    static func text(row: LibraryRow, grouping: GalleryGrouping) -> Text {
        switch row.heading {
        case .shelf(let kind): return Text(key: kind.textKey)
        case .section(let section):
            switch section.heading {
            case .coverage(let title): return Text(verbatim: title)
            case .type(let type?): return Text(key: type.textKey)
            case .type(nil): return Text("gallery.section.untyped")
            }
        }
    }
}

/// سطر الصفّ: «N مادة» للصفوف الثلاثة، و«حدث ميداني · اليوم · 3 مواد» بالعنوان، و«اليوم · 3 مواد» بالنوع.
struct LibraryRowSubtitle: View {
    let row: LibraryRow
    let grouping: GalleryGrouping

    var body: some View {
        let count = Text("gallery.section.count \(row.materials.count)")
        switch row.heading {
        case .shelf:
            count
        case .section(let section):
            let dot = Text(verbatim: " \u{00B7} ")
            let day = galleryDayText(section.newest)
            if grouping == .coverage, let type = section.primaryType {
                Text(key: type.textKey) + dot + day + dot + count
            } else {
                day + dot + count
            }
        }
    }
}

/// «الكل»: شبكة صفّ واحد كاملًا، ببطاقتين في السطر كما في الصفّ، والصفحات التالية عند بلوغ آخرها.
struct LibrarySectionView: View {
    let section: LibrarySection
    @EnvironmentObject private var model: MyMaterialsModel
    @EnvironmentObject private var queue: UploadQueueModel
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        let locals = libraryLocalOriginals(model.items, queue: queue)
        let row = LibraryHome.row(id: section.rowId, in: model.items, grouping: section.grouping, filter: section.filter) { m in
            MaterialMedia.kind(of: m, localMimeType: locals[m.id]?.mimeType)
        }
        let column = GridItem(.flexible(), spacing: VL.Space.s4, alignment: .top)
        ScrollView {
            LazyVStack(alignment: .leading, spacing: VL.Space.s5) {
                if let row {
                    LibraryRowSubtitle(row: row, grouping: section.grouping).vlText(.caption).foregroundStyle(Color.vl.textSecondary)
                    LazyVGrid(columns: Array(repeating: column, count: dynamicTypeSize.isAccessibilitySize ? 1 : LibraryHome.cardsPerRow),
                              alignment: .leading, spacing: VL.Space.s5) {
                        ForEach(row.materials, id: \.id) { m in
                            NavigationLink(value: HomeRoute.play(m.id)) {
                                GalleryCell(material: m, local: locals[m.id], showsTitle: true,
                                            aspect: LibraryHome.cardAspect, compactStates: true)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                } else if !model.loading {
                    VLEmptyState(title: "gallery.filtered.empty", message: "gallery.filtered.hint")
                }
                if !model.reachedEnd, !model.items.isEmpty {
                    ProgressView()
                        .frame(maxWidth: .infinity, minHeight: VL.Size.touchMin)
                        .task(id: model.pages) {
                            guard !Task.isCancelled else { return }
                            model.loadMoreIfNeeded()
                        }
                }
            }
            .padding(VL.Space.s5)
        }
        .vlScreen()
        .navigationTitle(row.map { LibraryRowTitle.text(row: $0, grouping: section.grouping) } ?? Text("materials.title"))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.refresh() }
    }
}
