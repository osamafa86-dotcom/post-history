package net.palpost.library.core.send

import com.squareup.moshi.Types
import kotlinx.coroutines.test.runTest
import net.palpost.library.api.apis.MaterialsApi
import net.palpost.library.api.infrastructure.Serializer
import net.palpost.library.api.models.DisplayName
import net.palpost.library.api.models.MaterialType
import net.palpost.library.api.models.Priority
import net.palpost.library.api.models.Sensitivity
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

class MaterialRequestsTest {
    private lateinit var server: MockWebServer

    @Before fun start() { server = MockWebServer().apply { start() } }
    @After fun stop() { server.shutdown() }

    private fun request(stated: Sensitivity? = null) = MaterialRequests.create(
        title = "A field title (1/2)", types = setOf(MaterialType.report), governorate = " جنين ", area = " يعبد ",
        priority = Priority.normal, displayName = DisplayName(DisplayName.Mode.real_name), formVersion = 3, dynamicFields = emptyMap(),
        shotAt = null, gps = null, tags = setOf("tag"), stated = stated,
    )

    /** The body the generated client puts on the wire for `POST /materials`, read back as JSON. */
    private suspend fun sentBody(stated: Sensitivity? = null): Map<String, Any?> {
        server.enqueue(MockResponse().setResponseCode(503))
        MaterialsApi(server.url("/v1").toString().trimEnd('/'), OkHttpClient()).createMaterialWithHttpInfo("key-1", request(stated))
        val recorded = server.takeRequest()
        assertEquals("/v1/materials", recorded.path)
        val adapter = Serializer.moshi.adapter<Map<String, Any?>>(Types.newParameterizedType(Map::class.java, String::class.java, Any::class.java))
        return adapter.fromJson(recorded.body.readUtf8())!!
    }

    @Test
    fun `the create request says nothing about sensitivity, no key at all and not three false flags`() = runTest {
        val body = sentBody()
        assertFalse("sensitivity must be absent (not stated)", body.containsKey("sensitivity"))
        assertFalse(body.keys.any { it in setOf("minors", "injured", "graphic") })
        assertEquals("جنين", body["governorate"])
        assertEquals("يعبد", body["city"])
    }

    @Test
    fun `an old draft's complete answer is the reporter's own statement and is sent as it was`() = runTest {
        val stated = MaterialRequests.statedFromDraft(minors = true, injured = false, graphic = false)
        assertEquals(mapOf("minors" to true, "injured" to false, "graphic" to false), sentBody(stated)["sensitivity"])
    }

    @Test
    fun `a partial old answer is never completed by guessing`() {
        assertNull(MaterialRequests.statedFromDraft(minors = true, injured = null, graphic = false))
        assertNull(MaterialRequests.statedFromDraft(null, null, null))
        assertEquals(Sensitivity(false, false, false), MaterialRequests.statedFromDraft(false, false, false))
    }
}
