import MaterialsCore
import PostHistoryAPI
import SwiftUI

/// المكان (ADR 0126): المحافظة من القائمة (المحافظات الست عشرة بإقليميها) ثم «المنطقة» من مناطق تلك المحافظة، بحثًا بالعربية أو
/// الإنجليزية، وفي آخر القائمة «غير موجودة في القائمة؟ اكتبها» (القائمة قد تُغفل تجمّعًا صغيرًا، ولا يُمنع إرسال لذلك). يُحفظ الاسم
/// العربي للمحافظة والمنطقة، أو ما كتبه المراسل. تُتذكَّران بعد الإرسال. لا إحداثيات.
/// محافظة محفوظة من قبل في القائمة تفتح على مناطقها مباشرةً، والرجوع يعيد إلى المحافظات.
struct PlaceEditor: View {
    @Binding var governorate: String
    @Binding var city: String
    let catalog: PlaceCatalog
    /// محافظة متذكَّرة كُتبت نصًّا قبل القائمة وليست منها: يُقال للمراسل لماذا يختار من جديد.
    var notListed: String?

    @Environment(\.dismiss) private var dismiss
    @State private var path: [String]

    private var language: String? { PlaceNames.language }

    /// المحافظة المختارة من قبل وهي في القائمة: تُفتح مناطقها أولًا (بلا حركة دفع عند الظهور)، فتغيير المنطقة لمسة واحدة.
    init(governorate: Binding<String>, city: Binding<String>, catalog: PlaceCatalog, notListed: String? = nil) {
        _governorate = governorate
        _city = city
        self.catalog = catalog
        self.notListed = notListed
        _path = State(initialValue: catalog.isListed(governorate: governorate.wrappedValue) ? [governorate.wrappedValue] : [])
    }

    var body: some View {
        NavigationStack(path: $path) {
            governorates
                .navigationTitle(Text("material.governorate"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("material.cancel") { dismiss() } } }
                .navigationDestination(for: String.self) { name in
                    if let listed = catalog.governorate(named: name) {
                        AreaPicker(governorate: listed, current: name == governorate ? city : "", language: language) { area in
                            governorate = listed.nameAr
                            city = area
                            dismiss()
                        }
                    }
                }
        }
        .presentationDetents([.large])
    }

    private var governorates: some View {
        List {
            Section {
                Text("send.place.help").vlText(.body).foregroundStyle(Color.vl.textSecondary)
                    .listRowBackground(Color.clear)
                if let notListed, !notListed.isEmpty {
                    VLNote(tone: .warn, systemImage: "mappin.slash", text: Text("send.place.repick \(notListed)"))
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                }
            }
            ForEach(catalog.regions) { group in
                Section {
                    ForEach(group.governorates, id: \.nameAr) { item in
                        NavigationLink(value: item.nameAr) {
                            PlaceRow(name: language == "ar" ? item.nameAr : item.nameEn,
                                     detail: language == "ar" ? nil : item.nameAr,
                                     selected: item.nameAr == governorate)
                        }
                        .listRowBackground(Color.vl.bgRaised)
                    }
                } header: {
                    Text(key: group.textKey).vlText(.label).foregroundStyle(Color.vl.textSecondary)
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Color.vl.bgBase.ignoresSafeArea())
    }
}

/// «المنطقة»: مناطق المحافظة المختارة وحدها بترتيب القائمة، بحثٌ يطوي الهمزات والتاء المربوطة (`PlaceSearch`)، ثم صف الكتابة الحرة.
private struct AreaPicker: View {
    let governorate: PlaceGovernorate
    /// المنطقة المحفوظة لهذه المحافظة (من القائمة أو مكتوبة)، أو فارغة.
    let current: String
    let language: String?
    let pick: (String) -> Void

    @State private var query = ""
    @State private var typing = false
    @State private var typed = ""
    @FocusState private var typedFocused: Bool

    private var results: [PlaceArea] { PlaceSearch.match(query, in: governorate.areas) }
    private var typedTooLong: Bool { AreaText.normalize(typed).unicodeScalars.count > AreaText.maxLength }

    var body: some View {
        List {
            Section {
                ForEach(results, id: \.nameAr) { area in
                    Button { pick(area.nameAr) } label: {
                        PlaceRow(name: language == "ar" ? area.nameAr : area.nameEn,
                                 detail: language == "ar" ? nil : area.nameAr,
                                 selected: area.nameAr == current)
                    }
                    .buttonStyle(.plain)
                    .listRowBackground(Color.vl.bgRaised)
                }
                if results.isEmpty {
                    Text("place.area.noMatch").vlText(.body).foregroundStyle(Color.vl.textSecondary)
                        .listRowBackground(Color.vl.bgRaised)
                }
            } header: {
                // المحافظة المختارة فوق مناطقها: «المنطقة» في العنوان، ومحافظتها هنا.
                Text(verbatim: language == "ar" ? governorate.nameAr : governorate.nameEn)
                    .vlText(.label).foregroundStyle(Color.vl.textSecondary)
            }
            Section {
                if typing {
                    TextField(text: $typed, prompt: Text(verbatim: "")) { Text("place.area.typedName") }
                        .vlText(.body)
                        .foregroundStyle(Color.vl.textPrimary)
                        .focused($typedFocused)
                        .submitLabel(.done)
                        .onSubmit(useTyped)
                        .frame(minHeight: VL.Size.touchMin)
                        .listRowBackground(Color.vl.bgRaised)
                    if typedTooLong {
                        VLFieldError(text: Text("send.need.areaTooLong")).listRowBackground(Color.vl.bgRaised)
                    }
                    Button("send.place.done", action: useTyped)
                        .buttonStyle(.vlSolid)
                        .disabled(!AreaText.isValid(typed))
                        .listRowInsets(EdgeInsets())
                        .listRowBackground(Color.clear)
                } else {
                    Button {
                        typed = AreaText.normalize(query)
                        typing = true
                        typedFocused = true
                    } label: {
                        Label { Text("place.area.notListed").vlText(.headline) } icon: { Image(systemName: "square.and.pencil") }
                            .foregroundStyle(Color.vl.textBrand)
                            .frame(maxWidth: .infinity, minHeight: VL.Size.touchMin, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .listRowBackground(Color.vl.bgRaised)
                }
            } footer: {
                if typing { Text("place.area.typeHint").vlText(.caption).foregroundStyle(Color.vl.textSecondary) }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Color.vl.bgBase.ignoresSafeArea())
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: Text("place.area.search"))
        .navigationTitle(Text("place.area.title"))
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            // منطقة مكتوبة من قبل لهذه المحافظة: حقل الكتابة مفتوح بها.
            if !current.isEmpty, !governorate.areas.contains(where: { $0.nameAr == current }) {
                typed = current
                typing = true
            }
        }
    }

    private func useTyped() {
        guard AreaText.isValid(typed) else { return }
        pick(AreaText.normalize(typed))
    }
}

/// لغة الواجهة كما حلّها التطبيق (`ar` أو `en`)، لا لغة الهاتف: هاتف بلغة لا يدعمها التطبيق يعرض الواجهة العربية، فتبقى الأسماء عربية.
enum PlaceNames {
    static var language: String? { Bundle.main.preferredLocalizations.first }
}

/// صف مكان: الاسم بلغة الواجهة (والعربي تحته في غيرها: هو ما يُحفظ ويُبحث به)، وعلامة المختار لقارئ الشاشة لا بلون وحده.
private struct PlaceRow: View {
    let name: String
    let detail: String?
    let selected: Bool

    var body: some View {
        HStack(spacing: VL.Space.s3) {
            VStack(alignment: .leading, spacing: VL.Space.s1) {
                Text(verbatim: name).vlText(selected ? .headline : .body).foregroundStyle(Color.vl.textPrimary)
                if let detail, detail != name {
                    Text(verbatim: detail).vlText(.caption).foregroundStyle(Color.vl.textSecondary)
                }
            }
            Spacer(minLength: VL.Space.s3)
            if selected {
                Image(systemName: "checkmark").foregroundStyle(Color.vl.textBrand).accessibilityHidden(true)
            }
        }
        .frame(minHeight: VL.Size.touchMin)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}
