import Foundation
import MaterialsCore
import PostHistoryAPI

/// قائمة الأماكن المعروضة (ADR 0126): اللقطة المضمّنة في التطبيق، أو آخر رد محفوظ من `GET /places`. التحديث بـ `If-None-Match`
/// (`PlacesStore`) من باب واحد (`RefreshGate`): طلب واحد في الطريق، ولا طلب والقائمة طازجة (ست ساعات؛ تتغيّر نادرًا)، ومهلة
/// متزايدة بعد الفشل. بلا شبكة تبقى المعروضة كما هي، فالاختيار من القائمة يعمل من أول تشغيل.
@MainActor
final class PlacesModel: ObservableObject {
    @Published private(set) var catalog: PlaceCatalog
    private let store: PlacesStore
    private let api: PostHistoryAPIAPIConfiguration
    private let gate = RefreshGate(policy: RefreshGate.Policy(freshFor: 6 * 3600))

    /// قائمة عامة لا بيانات مراسل فيها: في مجلد Caches الذي يمحوه المسح الطارئ (وبعده تعود اللقطة).
    static var cacheFile: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("PlacesCache.json")
    }

    init(api: PostHistoryAPIAPIConfiguration) {
        let store = PlacesStore(fileURL: Self.cacheFile)
        self.api = api
        self.store = store
        catalog = store.current()
    }

    /// تطلبه شاشة الإرسال ومحرّر المكان عند ظهورهما؛ الباب يمنع تكراره.
    func refresh() async {
        let store = self.store, api = self.api
        await gate.run(.ifStale) { [weak self] in
            let latest = try await store.refresh { etag in try await PlacesFetch.request(ifNoneMatch: etag, configuration: api) }
            await self?.show(latest)
        }
    }

    /// لا نشر لقيمة لم تتغيّر.
    private func show(_ latest: PlaceCatalog) {
        if latest != catalog { catalog = latest }
    }
}
