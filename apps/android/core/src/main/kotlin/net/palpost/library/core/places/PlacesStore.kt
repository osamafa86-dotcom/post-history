package net.palpost.library.core.places

import com.squareup.moshi.Types
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import net.palpost.library.api.apis.ReferenceApi
import net.palpost.library.api.infrastructure.ClientError
import net.palpost.library.api.infrastructure.ClientException
import net.palpost.library.api.infrastructure.Redirection
import net.palpost.library.api.infrastructure.Serializer
import net.palpost.library.api.infrastructure.ServerError
import net.palpost.library.api.infrastructure.ServerException
import net.palpost.library.api.infrastructure.Success
import net.palpost.library.api.models.Places

/** آخر ردٍّ من `GET /places` محفوظًا على الهاتف: الوثيقة ووسمها `ETag`، في ملف واحد ([encode]). */
data class CachedPlaces(val json: String, val etag: String?) {
    fun encode(): String = adapter.toJson(mapOf("etag" to etag, "places" to json))

    companion object {
        private val adapter by lazy {
            Serializer.moshi.adapter<Map<String, Any?>>(Types.newParameterizedType(Map::class.java, String::class.java, Any::class.java)).serializeNulls()
        }

        /** ما لا يُقرأ = لا شيء محفوظ (تعود القائمة المضمَّنة). */
        fun decode(text: String): CachedPlaces? = runCatching {
            val m = adapter.fromJson(text) ?: return null
            CachedPlaces(m["places"] as? String ?: return null, (m["etag"] as? String)?.takeIf { it.isNotBlank() })
        }.getOrNull()
    }
}

/** ملف الذاكرة المؤقتة؛ قراءة ما لا يُقرأ = لا شيء. */
interface PlacesCache {
    fun read(): CachedPlaces?
    fun write(value: CachedPlaces)
}

/** جواب `GET /places` بـ `If-None-Match`. */
sealed interface PlacesFetch {
    data object NotModified : PlacesFetch
    data class Fresh(val document: Places, val etag: String?) : PlacesFetch
}

/**
 * قائمة الأماكن على الهاتف (ADR 0126): النسخة المضمَّنة في البناء من `contracts/places/palestine.json`، أو آخر ردٍّ محفوظ من
 * `GET /places` إن كان صالحًا وليس أقدم منها (`version` بصيغة `YYYY-MM-DD` يُقارَن نصًّا)، فيعمل الإرسال الأول دون اتصال. [refresh] يسأل الخادم
 * بوسم المحفوظ (`If-None-Match`): `304` لا يغيّر شيئًا، و`200` بوثيقة صالحة يُحفظ ويحلّ محلّ القائمة، وما سواهما يُبقي ما كان.
 */
class PlacesStore(
    private val bundledJson: () -> String,
    private val cache: PlacesCache,
    private val fetch: suspend (ifNoneMatch: String?) -> PlacesFetch,
) {
    private val lock = Mutex()
    private val bundled: PlaceDirectory by lazy { checkNotNull(PlaceDirectory.parse(bundledJson())) { "places snapshot unreadable" } }

    /** الوسم الذي يُرسل مع السؤال التالي: وسم المحفوظ المعتمَد وحده. */
    @Volatile private var etag: String? = null

    private val _directory: MutableStateFlow<PlaceDirectory> by lazy { MutableStateFlow(initial()) }
    val directory: StateFlow<PlaceDirectory> get() = _directory

    val current: PlaceDirectory get() = _directory.value

    private fun initial(): PlaceDirectory {
        val saved = runCatching { cache.read() }.getOrNull()
        val parsed = saved?.let { PlaceDirectory.parse(it.json) }
        if (parsed != null && parsed.version >= bundled.version) {
            etag = saved.etag
            return parsed
        }
        etag = null
        return bundled
    }

    /** يجدّد القائمة من الخادم؛ يعيد true إن تغيّرت. لا يرمي: الإرسال لا ينتظر القائمة ولا يتعطل بغيابها. */
    suspend fun refresh(): Boolean = lock.withLock {
        _directory.value // يقرأ المحفوظ أولًا فيُعرف وسمه
        val result = runCatching { fetch(etag) }.getOrNull() ?: return@withLock false
        when (result) {
            PlacesFetch.NotModified -> false
            is PlacesFetch.Fresh -> {
                if (!PlaceDirectory.usable(result.document)) return@withLock false
                val json = PlaceDirectory.toJson(result.document)
                val next = PlaceDirectory.parse(json) ?: return@withLock false
                runCatching { cache.write(CachedPlaces(json, result.etag)) }
                etag = result.etag
                _directory.value = next
                true
            }
        }
    }

    companion object {
        /** `GET /places` بالعميل المولَّد: `304` = لم يتغيّر، و`200` بالوثيقة ووسمها؛ وغيرهما خطأ. */
        fun fetcher(api: () -> ReferenceApi): suspend (String?) -> PlacesFetch = { ifNoneMatch ->
            when (val r = api().listPlacesWithHttpInfo(ifNoneMatch = ifNoneMatch)) {
                is Success -> PlacesFetch.Fresh(checkNotNull(r.data) { "empty places body" }, header(r.headers, "ETag"))
                is Redirection -> if (r.statusCode == 304) PlacesFetch.NotModified else error("places: unexpected ${r.statusCode}")
                is ClientError -> throw ClientException("places: ${r.statusCode}", r.statusCode, r)
                is ServerError -> throw ServerException("places: ${r.statusCode}", r.statusCode, r)
                else -> error("places: unexpected response")
            }
        }

        private fun header(headers: Map<String, List<String>>, name: String): String? =
            headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value?.firstOrNull()?.takeIf { it.isNotBlank() }
    }
}
