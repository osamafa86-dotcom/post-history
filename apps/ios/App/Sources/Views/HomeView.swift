import MaterialsCore
import SwiftUI
import UploadCore

/// وجهات الرئيسية: تفاصيل المادة من إشعار عنها (`material`) أو من بطاقة في المكتبة تشغّلها فورًا (`play`، ADR 0125)، وشبكة صفّ
/// كاملًا من «الكل» (`section`).
enum HomeRoute: Hashable { case uploads, material(UUID), play(UUID), section(LibrarySection), notifications, settings }

/// 03 · الرئيسية مكتبة مرئية لكل الأدوار (ADR 0125، قرار المالك 2026-12-10): التحية والجرس والإعدادات، ثم للمراسل وحده زرّ «إرسال
/// من الميدان» أصغر من قبل ومسوداته وما لم يكتمل من رفعه، ثم المكتبة (`LibraryContent`): الرقاقات وصفوف «الأحدث» و«عاجل» و«قصص
/// مصورة» والمجموعات. الإرسال (04) يغطي الشاشة، والرفع (05) والمادة والإشعارات والإعدادات تُدفع فوقها، والإيصال (06) ورقة. مدخل
/// «المشاركة من المعرض» يأتي مع امتداد المشاركة لاحقًا (ADR 0088).
struct HomeView: View {
    @EnvironmentObject private var app: AppModel
    @EnvironmentObject private var queue: UploadQueueModel
    @EnvironmentObject private var notifications: NotificationsModel
    @EnvironmentObject private var materials: MyMaterialsModel
    @State private var path: [HomeRoute] = []
    @State private var sending = false
    @State private var editingDraft: MaterialDraft?
    /// شاشة الإرسال ظاهرة حتى يكتمل إغلاقها. الإيصال ينتظرها: إرسالة وصلت ملفاتها أثناء الحلقة يُقرَّر إيصالها عند «أرسل» نفسها،
    /// وورقةٌ تُطلب فوق غطاء يُغلق لا تظهر، وقد عُلِّم الإيصال معروضًا فلا يعود.
    @State private var sendCoverShown = false
    @State private var draftToDelete: MaterialDraft?
    /// المكتبة: التجميع محفوظ، والرقاقة وفلاتر الورقة للجلسة (`LibraryContent`).
    @AppStorage("materials.grouping") private var groupingRaw = GalleryGrouping.coverage.rawValue
    @State private var filter = GalleryFilter()
    @State private var showOptions = false

    private var grouping: GalleryGrouping { GalleryGrouping(rawValue: groupingRaw) ?? .coverage }

    var body: some View {
        let library = LibraryHome.header(app.sendAccess)
        NavigationStack(path: $path) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: VL.Space.s6) {
                    header
                    if library.showsSend { sendEntry }
                    draftsSection
                    unfinishedUploads
                    LibraryContent(header: library, grouping: grouping, filter: $filter, showOptions: $showOptions) { openSend() }
                }
                .padding(VL.Space.s5)
            }
            .vlScreen()
            .refreshable { await materials.refresh() }
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: HomeRoute.self) { route in
                switch route {
                case .uploads: UploadsScreen()
                case .material(let id): MaterialDetailView(materialId: id)
                case .play(let id): MaterialDetailView(materialId: id, autoplay: true)
                case .section(let section): LibrarySectionView(section: section)
                case .notifications: NotificationsView()
                case .settings: SettingsScreen()
                }
            }
            .sheet(isPresented: $showOptions) {
                GalleryOptionsSheet(grouping: Binding(get: { grouping }, set: { groupingRaw = $0.rawValue }), filter: $filter)
            }
        }
        .tint(Color.vl.actionPrimary)
        .fullScreenCover(isPresented: $sending, onDismiss: { sendCoverShown = false }) {
            SendScreen(onSent: showUploads).onAppear { sendCoverShown = true }
        }
        .fullScreenCover(item: $editingDraft, onDismiss: { sendCoverShown = false }) { draft in
            SendScreen(draft: draft, onSent: showUploads).onAppear { sendCoverShown = true }
        }
        .sheet(item: Binding<ReceiptTarget?>(get: { sending || editingDraft != nil || sendCoverShown ? nil : queue.presentedReceipt },
                                             set: { if let target = $0 { queue.presentedReceipt = target } else { queue.receiptDismissed() } })) { target in
            // «موادي» هي الرئيسية نفسها الآن (ADR 0125).
            ReceiptScreen(target: target, onSendAnother: sendAfterSheet, onMyMaterials: { path = [] })
        }
        .confirmationDialog("draft.delete.confirm.title", isPresented: Binding(get: { draftToDelete != nil }, set: { if !$0 { draftToDelete = nil } }),
                            titleVisibility: .visible, presenting: draftToDelete) { draft in
            Button("draft.delete", role: .destructive) { queue.discardDraft(draft) }
            Button("material.cancel", role: .cancel) {}
        } message: { _ in
            Text("draft.delete.confirm.message")
        }
        .onChange(of: notifications.presented) { _, presented in
            guard presented else { return }
            notifications.presented = false
            path = [.notifications]
        }
        .onChange(of: notifications.openedMaterialId) { _, id in
            guard let id else { return }
            path = [.material(id)]
        }
        // كل ظهور للرئيسية (ومنه عودتها بعد غطاء الإرسال) يمرّ بالباب نفسه (`RefreshGate`): لا طلب والنتيجة طازجة، ولا تكرار وطلب
        // في الطريق، ومهلة بعد الفشل. بدونه أطلقت المهمة نفسها مع ما تنشره نحو 76 زوجًا في ثانية (بناء TestFlight 13).
        .task {
            await app.loadProfile()
            // حساسية «آخر الإرسالات» من المواد على الخادم حين تُعرف (وإلا من الإرسالة على الهاتف، وإلا تُحجب).
            await materials.refreshIfStale()
            // استطلاع المكتبة كل 30 ثانية ما دامت الرئيسية ظاهرة.
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 30_000_000_000)
                guard !Task.isCancelled else { break }
                await materials.poll()
            }
        }
    }

    private func showUploads() { path = [.uploads] }

    /// شاشة الإرسال للمراسلين وحدهم: كل مدخل إليها (الزرّ، «موادي» الفارغة، «إرسال آخر»، مسودة) يمر من هنا.
    private func openSend() {
        guard app.canSend else { return }
        sending = true
    }

    /// «إرسال آخر» من الإيصال: تُفتح شاشة الإرسال بعد أن تُغلق ورقة الإيصال.
    private func sendAfterSheet() {
        Task {
            try? await Task.sleep(for: .milliseconds(450))
            openSend()
        }
    }

    /// «إرسال من الميدان» للمراسلين وحدهم (الخطة؛ ADR 0011 و0088)، أصغر من قبل كي تظهر المكتبة تحته دون تمرير طويل (ADR 0125).
    /// حساب بلا دور مراسل لا يرى الزرّ ولا ملاحظة عنه هنا؛ سطرها في الإعدادات.
    private var sendEntry: some View {
        Button { openSend() } label: { Label("home.send", systemImage: "bolt.fill") }
            .buttonStyle(VLButtonStyle(kind: .primary, size: .large))
    }

    // MARK: الرأس

    private var header: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: VL.Space.s3) {
                greeting
                Spacer(minLength: VL.Space.s3)
                headerButtons
            }
            VStack(alignment: .leading, spacing: VL.Space.s3) {
                greeting
                headerButtons
            }
        }
    }

    private var greeting: some View {
        let morning = Calendar.current.component(.hour, from: Date()) < 12
        let text: Text
        if let name = app.workName {
            text = morning ? Text("home.greeting.morning.named \(name)") : Text("home.greeting.evening.named \(name)")
        } else {
            text = morning ? Text("home.greeting.morning") : Text("home.greeting.evening")
        }
        return text.vlText(.title).foregroundStyle(Color.vl.textPrimary).accessibilityAddTraits(.isHeader)
    }

    private var headerButtons: some View {
        HStack(spacing: VL.Space.s3) {
            VLIconButton(systemImage: "bell", label: "notifications.title", badge: notifications.unreadCount) { path.append(.notifications) }
            Button("tab.settings") { path.append(.settings) }.buttonStyle(.vlOutlineSmall)
        }
    }

    // MARK: المسودات وآخر الإرسالات

    @ViewBuilder private var draftsSection: some View {
        if !queue.drafts.isEmpty {
            VStack(alignment: .leading, spacing: VL.Space.s3) {
                VLSectionHeader("drafts.title")
                ForEach(queue.drafts) { draft in
                    HStack(spacing: VL.Space.s2) {
                        // المسودة تُفتح في شاشة الإرسال، فلا تُفتح لحساب لا يرسل؛ وحذفها يبقى متاحًا.
                        Button { if app.canSend { editingDraft = draft } } label: {
                            HStack(spacing: VL.Space.s3) {
                                Image(systemName: "doc.text").foregroundStyle(Color.vl.textSecondary).accessibilityHidden(true)
                                VStack(alignment: .leading, spacing: VL.Space.s1) {
                                    Group { if draft.title.isEmpty { Text("draft.untitled") } else { Text(verbatim: draft.title) } }
                                        .vlText(.headline).foregroundStyle(Color.vl.textPrimary).lineLimit(2)
                                    Text("draft.files \(draft.files.count)").vlText(.caption).foregroundStyle(Color.vl.textSecondary)
                                }
                                Spacer(minLength: 0)
                            }
                            .frame(minHeight: VL.Size.touchMin)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(!app.canSend)
                        Button(role: .destructive) { draftToDelete = draft } label: {
                            Image(systemName: "trash").frame(width: VL.Size.touchMin, height: VL.Size.touchMin)
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(Color.vl.stateDanger)
                        .accessibilityLabel(Text("draft.delete"))
                    }
                    .padding(.horizontal, VL.Space.s4)
                    .padding(.vertical, VL.Space.s2)
                    .background(Color.vl.bgRaised, in: RoundedRectangle(cornerRadius: VL.Radius.md, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: VL.Radius.md, style: .continuous).strokeBorder(Color.vl.borderLine, lineWidth: VL.Border.hairline))
                }
            }
        }
    }

    /// آخر الإرسالات ما لم تصل بعد (جارية أو متوقفة أو تعذّرت)، ثلاثة على الأكثر؛ ما وصل تعرضه المكتبة تحتها.
    @ViewBuilder private var unfinishedUploads: some View {
        let recent = Array(queue.recentOriginals.filter { rec in
            switch rec.phase {
            case .verified, .deduplicated: return false
            default: return true
            }
        }.prefix(3))
        if !recent.isEmpty {
            VStack(alignment: .leading, spacing: VL.Space.s3) {
                VLSectionHeader("home.recent")
                ForEach(recent, id: \.id) { rec in
                    let item = queue.item(rec)
                    Button { path.append(.uploads) } label: {
                        UploadRow(title: rec.materialTitle ?? rec.filename,
                                  thumbnailPath: queue.localCopies.contains(rec.id) ? rec.sourcePath : nil,
                                  isVideo: rec.mimeType?.hasPrefix("video") ?? false, item: item,
                                  status: UploadRowStatus.make(item, network: queue.networkState),
                                  concealed: queue.concealsPreview(rec, materials: materials.items))
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint(Text("home.recent.hint"))
                }
            }
        }
    }
}
