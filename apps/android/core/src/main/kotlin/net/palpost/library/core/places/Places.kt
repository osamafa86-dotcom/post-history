package net.palpost.library.core.places

import net.palpost.library.api.infrastructure.Serializer
import net.palpost.library.api.models.PlaceArea
import net.palpost.library.api.models.PlaceGovernorate
import net.palpost.library.api.models.Places
import net.palpost.library.core.send.ArabicFold

/**
 * قائمة الأماكن (ADR 0126): المحافظات الست عشرة ومناطق كلٍّ منها (مدن وبلدات وقرى ومخيمات) بالشكل المولَّد من
 * `contracts/schemas/places.json`. مصدرها نسخة مضمَّنة في التطبيق من `contracts/places/palestine.json` وقت البناء، ثم آخر
 * ردٍّ من `GET /places` ([PlacesStore]). القيمة المخزّنة في المادة `name_ar` للمحافظة، و`city` اسم المنطقة أو نصّ حرّ.
 */
class PlaceDirectory(val document: Places) {
    /** إصدار القائمة (`YYYY-MM-DD`، معرّف نصي): يُقارَن نصًّا، فالأحدث يغلب بين النسخة المضمَّنة والمحفوظة. */
    val version: String get() = document.version
    val governorates: List<PlaceGovernorate> get() = document.governorates
    private val byName: Map<String, PlaceGovernorate> = document.governorates.associateBy { it.nameAr }

    /** المحافظة باسمها العربي المخزَّن كما هو (بعد قصّ الفراغ)، أو null لاسمٍ ليس في القائمة. */
    fun governorate(nameAr: String): PlaceGovernorate? = byName[nameAr.trim()]

    fun isGovernorate(name: String): Boolean = governorate(name) != null

    /** مناطق المحافظة بترتيب القائمة (أبجديًا بالعربية)، أو لا شيء لمحافظة ليست فيها. */
    fun areas(governorate: String): List<PlaceArea> = governorate(governorate)?.areas.orEmpty()

    /** المنطقة اسمٌ من قائمة المحافظة لا نصٌّ حرّ. */
    fun isListedArea(governorate: String, area: String): Boolean = areas(governorate).any { it.nameAr == area.trim() }

    /** البحث في مناطق المحافظة وحدها ([AreaSearch]). */
    fun search(governorate: String, query: String): List<PlaceArea> = AreaSearch.match(areas(governorate), query)

    companion object {
        /** مسار النسخة المضمَّنة بين موارد الوحدة (مهمة `bundlePlaces` في `core/build.gradle.kts`). */
        const val BUNDLED_RESOURCE = "/net/palpost/library/core/places/palestine.json"

        private val adapter by lazy { Serializer.moshi.adapter(Places::class.java) }

        /** يقرأ وثيقة الأماكن ويرفض ما لا يصلح قائمةً: بلا محافظات، أو محافظة بلا اسم، أو اسمان متكرران. */
        fun parse(json: String): PlaceDirectory? = runCatching { adapter.fromJson(json) }.getOrNull()?.takeIf(::usable)?.let(::PlaceDirectory)

        fun toJson(document: Places): String = adapter.toJson(document)

        fun usable(d: Places): Boolean {
            if (d.governorates.isEmpty()) return false
            if (d.governorates.any { it.nameAr.isBlank() }) return false
            return d.governorates.map { it.nameAr }.toSet().size == d.governorates.size
        }

        /** النسخة المضمَّنة في التطبيق: تعمل دون اتصال من أول تشغيل. */
        fun bundledJson(): String = checkNotNull(PlaceDirectory::class.java.getResourceAsStream(BUNDLED_RESOURCE)) { "places snapshot missing" }
            .use { it.readBytes().toString(Charsets.UTF_8) }

        fun bundled(): PlaceDirectory = checkNotNull(parse(bundledJson())) { "places snapshot unreadable" }
    }
}

/**
 * البحث في مناطق المحافظة المختارة: بالعربية بطيّ الهمزات والتاء المربوطة والألف المقصورة والتشكيل ([ArabicFold])، وبالإنجليزية
 * بلا حالة أحرف. ما يبدأ اسمُه أو إحدى كلماته بالنص أولًا، ثم ما يحويه، وكلٌّ بترتيب القائمة. والنص الفارغ يعيد القائمة كلها.
 */
object AreaSearch {
    fun key(s: String): String = ArabicFold.key(s.trim()).replace(WHITESPACE, " ")

    fun match(areas: List<PlaceArea>, query: String): List<PlaceArea> {
        val q = key(query)
        if (q.isEmpty()) return areas
        val starts = ArrayList<PlaceArea>()
        val contains = ArrayList<PlaceArea>()
        for (a in areas) {
            val names = listOf(key(a.nameAr), key(a.nameEn))
            when {
                names.any { n -> n.startsWith(q) || n.split(' ').any { w -> w.startsWith(q) || w.removePrefix(ARABIC_ARTICLE).startsWith(q) } } -> starts.add(a)
                names.any { it.contains(q) } -> contains.add(a)
            }
        }
        return starts + contains
    }

    private val WHITESPACE = Regex("\\s+")
    private const val ARABIC_ARTICLE = "ال"
}

/** قاعدة المكان قبل الإرسال (ADR 0126): المحافظة من القائمة وحدها، والمنطقة من قائمتها أو نصّ حرّ 1–64 محرفًا. */
object PlaceRules {
    /** `MaterialCreate.city` في العقد: 1–64 (نقاط ترميز). */
    const val AREA_MAX = 64

    enum class Problem { GOVERNORATE_MISSING, GOVERNORATE_UNLISTED, AREA_MISSING, AREA_TOO_LONG }

    fun check(directory: PlaceDirectory, governorate: String, area: String): Problem? {
        val g = governorate.trim()
        val a = area.trim()
        return when {
            g.isEmpty() -> Problem.GOVERNORATE_MISSING
            !directory.isGovernorate(g) -> Problem.GOVERNORATE_UNLISTED
            a.isEmpty() -> Problem.AREA_MISSING
            a.codePointCount(0, a.length) > AREA_MAX -> Problem.AREA_TOO_LONG
            else -> null
        }
    }
}
