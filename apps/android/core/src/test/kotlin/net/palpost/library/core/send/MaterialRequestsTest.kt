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

    // Coordinator's decision 2026-12-11: a draft that already holds the reporter's answer sends it as stated; only a draft with no
    // recorded answer leaves `sensitivity` out.

    @Test
    fun `an old draft answered yes sends its flags`() = runTest {
        val stated = MaterialRequests.statedFromDraft(gate = "yes", minors = true, injured = false, graphic = false)
        assertEquals(mapOf("minors" to true, "injured" to false, "graphic" to false), sentBody(stated)["sensitivity"])
    }

    @Test
    fun `an old draft answered no sends all three false`() = runTest {
        val stated = MaterialRequests.statedFromDraft(gate = "no", minors = false, injured = false, graphic = false)
        assertEquals(mapOf("minors" to false, "injured" to false, "graphic" to false), sentBody(stated)["sensitivity"])
    }

    @Test
    fun `an old draft with no recorded answer leaves sensitivity out`() = runTest {
        val stated = MaterialRequests.statedFromDraft(gate = null, minors = null, injured = null, graphic = null)
        assertNull(stated)
        assertFalse(sentBody(stated).containsKey("sensitivity"))
    }

    @Test
    fun `a recorded answer reads as the previous screen read it`() {
        // «No» recorded: all three false, as the previous screen wrote them on «No».
        assertEquals(Sensitivity(false, false, false), MaterialRequests.statedFromDraft("no", null, null, null))
        assertEquals(Sensitivity(false, false, false), MaterialRequests.statedFromDraft(null, false, false, false))
        // «Yes» whose follow-ups were not all answered: what was answered stays, and no «no» the reporter did not give is written;
        // the unanswered flags are sent as set, the safe side (veiled, local, out of the catalogue until the desk corrects it).
        assertEquals(Sensitivity(true, true, true), MaterialRequests.statedFromDraft("yes", null, null, null))
        assertEquals(Sensitivity(false, true, true), MaterialRequests.statedFromDraft("yes", false, null, null))
        // A four-step draft without the gate, with partial answers, was «Yes» on the previous screen.
        assertEquals(Sensitivity(false, true, true), MaterialRequests.statedFromDraft(null, false, true, null))
        // Any flag set is a «yes», whatever gate was stored.
        assertEquals(Sensitivity(true, false, false), MaterialRequests.statedFromDraft("no", true, false, false))
    }

    @Test
    fun `the gate a re-saved draft writes reads back to the same statement`() {
        for (stated in listOf(Sensitivity(true, false, false), Sensitivity(false, false, false), null)) {
            val gate = MaterialRequests.gateOf(stated)
            assertEquals(stated, MaterialRequests.statedFromDraft(gate, stated?.minors, stated?.injured, stated?.graphic))
        }
    }
}
