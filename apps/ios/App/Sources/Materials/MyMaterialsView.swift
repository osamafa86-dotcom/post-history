import MaterialsCore
import PostHistoryAPI
import SwiftUI
import UploadCore

/// «موادي»: ما أرسله المراسل وحالاته الثلاث المستقلة والخط الزمني لكل مادة. بلا إحداثيات ولا أسماء مصادر.
@MainActor
final class MyMaterialsModel: ObservableObject {
    /// المواد وتقدّم الصفحات وآخر تحديث (`MaterialsListState`، مختبر): كل تحميل يأخذ تذكرة جيله حين يبدأ، ونتيجته تسقط إن مُسحت
    /// القائمة بعدها (المسح الطارئ والخروج والإبطال)، فلا تعود قائمة المراسل السابق إلى الذاكرة.
    @Published private(set) var list = MaterialsListState()
    @Published private(set) var loading = false
    /// صفحة تالية في الطريق أو في الطابور: «لا مواد بهذا الفلتر» لا تُقال قبل أن تنتهي.
    @Published private(set) var loadingMore = false
    @Published private(set) var timelines: [UUID: MaterialTimeline] = [:]
    var items: [PostHistoryAPI.Material] { list.items }
    /// تقدّم الصفحات (`MaterialsFeed.progress`) مع فشل آخر تحميل؛ مفتاح مهمة «الصفحة التالية» في آخر المعرض. لا يتغيّر إلا بطلب
    /// أُرسل (صفحة غيّرت المؤشر أو النهاية، أو طلب فشل أو نجح بعد فشل)، فتحميل بلا طلب لا يعيد المهمة ولا تدور (ADR 0089).
    var pages: PageProgress { list.pages }
    var reachedEnd: Bool { pages.reachedEnd }
    /// آخر تحميل فشل؛ الإلغاء ليس فشلًا (`LoadOutcome`).
    var failed: Bool { pages.failed }
    /// آخر تحديث ناجح؛ عند الفشل تبقى البيانات المعروضة مع شريط «غير محدّث منذ …».
    var lastUpdated: Date? { list.lastUpdated }
    let feed: MaterialsFeed
    /// «الصفحة التالية» يملكها النموذج في مهمة غير مهيكلة: لا يلغيها اختفاء آخر المعرض ولا تحميل آخر، ولا تُطلب غيرها وهي جارية
    /// أو في الطابور. الجيل يمنع مهمة ألغاها المسح من محو مهمة بعده.
    private var pageTask: Task<Void, Never>?
    private var pageGeneration = 0
    /// الظهور والاستطلاع يمرّان بباب واحد (`RefreshGate`، مختبر): طلب واحد في الطريق يشترك فيه من طلب أثناءه، ولا طلب والنتيجة
    /// طازجة (ولو كانت القائمة فارغة، كحساب بلا مواد)، ومهلة متزايدة بعد كل فشل. ظهور الرئيسية المتكرر لا يعيد `GET /materials`.
    private let gate = RefreshGate()
    private let transitions: @Sendable (UUID) async throws -> [TransitionRecord]
    /// رابط قراءة موقّع لمشتق (`getMaterialFileDownloadUrl`، ≤ 10 دقائق): يُطلب قبيل الاستعمال، ولا يُحفظ ولا يُسجَّل (ADR 0089).
    let downloadURL: @Sendable (_ materialId: UUID, _ fileId: UUID) async throws -> FileDownloadUrl

    init(feed: MaterialsFeed, transitions: @escaping @Sendable (UUID) async throws -> [TransitionRecord] = { _ in [] },
         downloadURL: @escaping @Sendable (UUID, UUID) async throws -> FileDownloadUrl = { _, _ in throw CancellationError() }) {
        self.feed = feed
        self.transitions = transitions
        self.downloadURL = downloadURL
    }

    /// السحب للتحديث: من الأول، وتسقط الصفحات المحمّلة. طلب المراسل نفسه، فلا ينتظر طزاجة ولا مهلة.
    func refresh() async {
        _ = try? await update(head: false)
    }

    /// الاستطلاع الدوري: الصفحة الأولى تُدمج فوق ما حُمّل (`MaterialsFeed.refreshHead`)، فلا يعود المعرض إلى أوله ولا تُعاد صفحاته.
    /// بعد فشل ينتظر مهلته.
    func poll() async {
        await gate.run(.poll) { [weak self] in
            guard let self else { return }
            try await self.update(head: true)
        }
    }

    /// الظهور (أول مرة، أو الرجوع من التفاصيل، أو عودة الرئيسية): لا طلب والنتيجة طازجة أو بعد فشل قريب، وإلا استطلاع لا يمس موضع
    /// المراسل. كان الشرط `!items.isEmpty`، فقائمة فارغة لا تُعدّ طازجة أبدًا ويُطلب في كل ظهور.
    func refreshIfStale() async {
        await gate.run(.ifStale) { [weak self] in
            guard let self else { return }
            try await self.update(head: true)
        }
    }

    /// يرمي إن فشل الطلب (بعد أن تُطبَّق النتيجة) ليحسب الباب مهلته؛ الإلغاء يُرمى كما هو ولا يُعدّ فشلًا (`LoadOutcome`).
    private func update(head: Bool) async throws {
        let ticket = list.ticket()
        setLoading(true)
        defer { setLoading(false) }
        do {
            let fresh: [PostHistoryAPI.Material]
            if head { fresh = try await feed.refreshHead() } else { fresh = try await feed.refresh() }
            await settle(ticket, .success(fresh), stamp: true)
        } catch {
            await settle(ticket, .failure(error))
            throw error
        }
    }

    /// ما لم يتغيّر لا يُنشر: كل نشر يعيد رسم الرئيسية و«موادي».
    private func setLoading(_ value: Bool) {
        if loading != value { loading = value }
    }

    /// آخر المعرض ظهر، أو تقدّمت صفحاته وهو ظاهر (فلتر يخفي ما حُمّل): الصفحة التالية إن أرادها `PageProgress.wantsNextPage`،
    /// ولا شيء إن كان طلبها جاريًا أو في الطابور. `retry` لزرّ «تحميل المزيد» بعد فشل.
    func loadMoreIfNeeded(retry: Bool = false) {
        guard pages.wantsNextPage(pending: pageTask != nil, retry: retry) else { return }
        pageGeneration += 1
        let generation = pageGeneration
        pageTask = Task {
            await loadMore()
            if generation == pageGeneration { pageTask = nil }
        }
    }

    private func loadMore() async {
        let ticket = list.ticket()
        loadingMore = true
        defer { loadingMore = false }
        do {
            let fresh = try await feed.loadMore()
            await settle(ticket, .success(fresh))
        } catch {
            await settle(ticket, .failure(error))
        }
    }

    /// بعد كل تحميل (`MaterialsListState.settle`): نتيجة تحميل بدأ قبل مسح تسقط؛ والإلغاء (مهمة ألغاها SwiftUI، أو طلب URLSession أُلغي
    /// معها) لا يُعدّ فشلًا فلا شريط ولا زرّ ولا «لا مواد بهذا الفلتر» قبل أوانها؛ والفشل يُبقي المعروض. وما لم يتغيّر لا يُنشر، فلا
    /// تُعاد الشاشات ولا مهمة آخر المعرض بلا سبب. التذكرة تُفحص بعد آخر انتظار، لحظة الكتابة.
    private func settle(_ ticket: MaterialsListState.Ticket, _ result: Result<[PostHistoryAPI.Material], any Error>,
                        stamp: Bool = false) async {
        let progress = await feed.progress
        var next = list
        next.settle(ticket, result, progress: progress, updatedAt: stamp ? Date() : nil)
        if next != list { list = next }
    }

    /// يحدّث مادة واحدة (شاشة التفاصيل، أو إشعار عن مادة لم تُحمَّل صفحتها)؛ `nil` إن تعذّر أو مُسحت القائمة أثناءه.
    @discardableResult
    func reload(_ id: UUID) async -> PostHistoryAPI.Material? {
        let ticket = list.ticket()
        let fresh = try? await feed.reload(id: id)
        let all = await feed.items
        var next = list
        guard next.replaceItems(ticket, with: all) else { return nil }
        if next != list { list = next }
        return fresh
    }

    func loadTimeline(_ id: UUID) async {
        let ticket = list.ticket()
        guard let records = try? await transitions(id), list.accepts(ticket) else { return }
        timelines[id] = MaterialTimeline(records)
    }

    /// المسح الطارئ والخروج والإبطال. الجيل يرتفع أولًا وقبل أي انتظار، فتحميل عادت نتيجته قبل `feed.clear()` لا يكتبها بعده.
    func clear() async {
        list.clear()
        timelines = [:]
        pageGeneration += 1
        pageTask?.cancel()
        pageTask = nil
        await feed.clear()
        // لا طزاجة ولا مهلة تُورَث لمن يدخل بعده.
        await gate.reset()
    }
}

/// يوم أحدث مادة في المجموعة بتقويم الهاتف: «اليوم» و«أمس» أو التاريخ.
func galleryDayText(_ date: Date) -> Text {
    switch GalleryDay.of(date, now: Date(), calendar: .current) {
    case .today: return Text("gallery.day.today")
    case .yesterday: return Text("gallery.day.yesterday")
    case .date(let day): return Text(verbatim: VLFormat.day(day))
    }
}

/// بطاقة مادة في المعرض: المصغّرة (الهاتف أولًا، ثم `thumbnail` الخادم لغير الحسّاسة) والمدة والحالات الثلاث؛ وقارئ الشاشة يقرأ
/// العنوان والنوع والمدة والحساسية والحالات بالترتيب.
struct GalleryCell: View {
    let material: PostHistoryAPI.Material
    let local: LocalOriginal?
    var showsTitle = false
    /// نسبة البطاقة (`MediaCard.aspect`)، والحالات مختصرة في صفوف الرئيسية.
    var aspect: CGFloat = 9 / 16
    var compactStates = false

    @EnvironmentObject private var model: MyMaterialsModel
    @State private var image: Image?
    @State private var localDuration: Double?

    private var kind: MediaKind { MaterialMedia.kind(of: material, localMimeType: local?.mimeType) }
    private var preview: PreviewSource { PlaybackSourcePolicy.thumbnail(for: material, local: local) }

    private var durationSeconds: Double? {
        if let ms = MaterialMedia.durationMs(of: material) { return Double(ms) / 1000 }
        return localDuration
    }

    /// المدة على البطاقة للفيديو وحده، ولا شيء بلا مدة معروفة.
    private var durationText: String? {
        guard kind == .video, let seconds = durationSeconds else { return nil }
        let text = VLFormat.duration(seconds)
        return text.isEmpty ? nil : text
    }

    var body: some View {
        let status = MaterialStatus(material)
        MediaCard(kind: kind == .video ? .video : .photo, thumbnail: image, duration: durationText,
                  status: status, sensitive: material.isSensitive, title: showsTitle ? material.title : nil,
                  aspect: aspect, compactStates: compactStates)
            .contentShape(Rectangle())
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(accessibilityText(status))
            .accessibilityHint(Text("gallery.card.hint"))
            .task(id: preview) { await load() }
    }

    /// الحسّاسة تُحمَّل صغيرة جدًا ثم تُموَّه (`MediaCard`)، فلا تفصيل يُستعاد منها؛ وغيرها بحجم البطاقة.
    private var thumbnailPixels: CGFloat { PlaybackSourcePolicy.conceals(material, revealed: false) ? 48 : 640 }

    private func load() async {
        switch preview {
        case .local(let original):
            image = await ThumbnailCache.shared.image(relativePath: original.relativePath, isVideo: !original.isImage, maxPixel: thumbnailPixels)
            if !original.isImage, MaterialMedia.durationMs(of: material) == nil {
                localDuration = await ThumbnailCache.shared.duration(relativePath: original.relativePath)
            }
        case .remote(let fileId):
            let fetch = model.downloadURL
            let materialId = material.id
            image = await ThumbnailCache.shared.remoteImage(fileId: fileId, maxPixel: thumbnailPixels) { try await fetch(materialId, fileId) }
        case .unavailable:
            image = nil
        }
    }

    private func accessibilityText(_ status: MaterialStatus) -> Text {
        let sep = Text("list.separator")
        var text = Text(verbatim: material.title) + sep + Text(key: kind.textKey)
        if kind == .video, let d = durationSeconds, d > 0 { text = text + sep + Text(verbatim: VLFormat.duration(d)) }
        if material.isSensitive { text = text + sep + Text("media.sensitive") }
        for track in MaterialStatus.Track.allCases {
            text = text + sep + Text(LocalizedStringKey(track.labelKey)) + Text(verbatim: ": ") + Text(LocalizedStringKey(status.badge(track).labelKey))
        }
        return text
    }
}

/// ورقة «العرض والتصفية»: التجميع (بعنوان التغطية أو بنوعها)، والتاريخ، ونوع التغطية، والحالة. كل مجموعة رقاقات لها اسم
/// لقارئ الشاشة، والمحدَّد بحبر داكن وسمة «محدَّد».
struct GalleryOptionsSheet: View {
    @Binding var grouping: GalleryGrouping
    @Binding var filter: GalleryFilter
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: VL.Space.s6) {
                    group("gallery.grouping") {
                        VLFilterChips(groupLabel: "gallery.grouping", options: GalleryGrouping.allCases.map { g in
                            (value: g, label: Text(key: g.textKey))
                        }, selection: $grouping)
                    }
                    group("gallery.date") {
                        VLFilterChips(groupLabel: "gallery.date", options: GalleryDateRange.allCases.map { r in
                            (value: r, label: Text(key: r.textKey))
                        }, selection: $filter.dateRange)
                    }
                    group("gallery.type") {
                        VLFilterChips(groupLabel: "gallery.type", options: typeOptions, selection: $filter.coverageType)
                    }
                    group("gallery.state") {
                        VLFilterChips(groupLabel: "gallery.state", options: stateOptions, selection: $filter.state)
                    }
                    if filter.sheetCount > 0 {
                        Button("gallery.clear") {
                            filter.dateRange = .any
                            filter.coverageType = nil
                            filter.state = nil
                        }
                        .buttonStyle(.vlOutline)
                    }
                }
                .padding(VL.Space.s5)
            }
            .vlScreen()
            .navigationTitle("gallery.options")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("gallery.done") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private var typeOptions: [(value: MaterialType?, label: Text)] {
        var options: [(value: MaterialType?, label: Text)] = [(value: nil, label: Text("gallery.type.any"))]
        for type in MaterialType.allCases where type != .unknownDefaultOpenApi {
            options.append((value: type, label: Text(key: type.textKey)))
        }
        return options
    }

    private var stateOptions: [(value: GalleryStateFilter?, label: Text)] {
        var options: [(value: GalleryStateFilter?, label: Text)] = [(value: nil, label: Text("gallery.state.any"))]
        for state in GalleryStateFilter.allCases {
            options.append((value: state, label: Text(key: state.textKey)))
        }
        return options
    }

    private func group<Content: View>(_ title: LocalizedStringKey, @ViewBuilder _ content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: VL.Space.s3) {
            VLSectionHeader(title)
            content()
        }
    }
}

extension UploadQueueModel {
    /// حجب صورة سجل في صفوف الرفع (آخر الإرسالات في الرئيسية، وشاشة الرفع) بقاعدة المعرض نفسها (`PlaybackSourcePolicy.concealsUpload`):
    /// المادة من «موادي» إن حُمّلت، وإلا جواب الإرسالة على الهاتف، وإلا تُحجب.
    func concealsPreview(_ rec: UploadRecord, materials: [PostHistoryAPI.Material]) -> Bool {
        PlaybackSourcePolicy.concealsUpload(material: materials.first { $0.id == rec.materialId },
                                            batch: batches.first { $0.materialIds.contains(rec.materialId) })
    }
}
