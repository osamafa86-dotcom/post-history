package net.palpost.library.core.places

import kotlinx.coroutines.test.runTest
import net.palpost.library.api.apis.ReferenceApi
import net.palpost.library.api.models.PlaceArea
import net.palpost.library.api.models.PlaceGovernorate
import net.palpost.library.api.models.Places
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class PlacesStoreTest {
    private lateinit var server: MockWebServer
    private val cache = MemoryCache()

    private class MemoryCache : PlacesCache {
        var value: CachedPlaces? = null
        var writes = 0
        override fun read(): CachedPlaces? = value
        override fun write(value: CachedPlaces) { this.value = value; writes++ }
    }

    private val bundled = PlaceDirectory.bundledJson()

    private fun doc(version: String, areaName: String) = Places(
        version = version, source = "test",
        governorates = listOf(
            PlacesFixtures.governorate("PS0101", "جنين", "Jenin", PlaceGovernorate.Region.west_bank, PlacesFixtures.area(areaName, "Area", PlaceArea.Kind.village)),
        ),
    )

    private fun store() = PlacesStore({ bundled }, cache, PlacesStore.fetcher { ReferenceApi(server.url("/v1").toString().trimEnd('/'), OkHttpClient()) })

    @Before fun start() { server = MockWebServer().apply { start() } }
    @After fun stop() { server.shutdown() }

    @Test
    fun `first run works offline from the snapshot built into the app`() = runTest {
        server.enqueue(MockResponse().setResponseCode(503))
        val s = store()
        assertEquals(16, s.current.governorates.size)
        assertFalse(s.refresh())
        assertEquals(16, s.current.governorates.size)
        assertNull(cache.value)
    }

    @Test
    fun `a fresh list is cached with its ETag, which the next ask sends, and 304 keeps the list`() = runTest {
        val fresh = doc("2099-01-01", "قرية")
        server.enqueue(MockResponse().setResponseCode(200).setHeader("ETag", "\"v2\"").setHeader("Content-Type", "application/json").setBody(PlaceDirectory.toJson(fresh)))
        server.enqueue(MockResponse().setResponseCode(304).setHeader("ETag", "\"v2\""))
        val s = store()
        assertTrue(s.refresh())
        assertNull("the first ask has no tag to send", server.takeRequest().getHeader("If-None-Match"))
        assertEquals(fresh, s.current.document)
        assertEquals("\"v2\"", cache.value!!.etag)
        val before = s.current
        assertFalse(s.refresh())
        val second = server.takeRequest()
        assertEquals("/v1/places", second.path)
        assertEquals("\"v2\"", second.getHeader("If-None-Match"))
        assertSame(before, s.current)
        assertEquals(1, cache.writes)
    }

    @Test
    fun `the next launch starts from the cached list and asks with its tag`() = runTest {
        val fresh = doc("2099-01-01", "قرية")
        cache.value = CachedPlaces(PlaceDirectory.toJson(fresh), "\"v2\"")
        server.enqueue(MockResponse().setResponseCode(304))
        val s = store()
        assertEquals(fresh, s.current.document)
        assertFalse(s.refresh())
        assertEquals("\"v2\"", server.takeRequest().getHeader("If-None-Match"))
    }

    @Test
    fun `a cached list older than the app's snapshot, or unreadable, gives way to the snapshot and its tag is not sent`() = runTest {
        cache.value = CachedPlaces(PlaceDirectory.toJson(doc("2000-01-01", "old")), "\"old\"")
        server.enqueue(MockResponse().setResponseCode(304))
        val s = store()
        assertEquals(16, s.current.governorates.size)
        s.refresh()
        assertNull(server.takeRequest().getHeader("If-None-Match"))
        cache.value = CachedPlaces("{broken", "\"x\"")
        assertEquals(16, store().current.governorates.size)
    }

    @Test
    fun `an answer that is not a usable list changes nothing`() = runTest {
        server.enqueue(MockResponse().setResponseCode(200).setHeader("ETag", "\"bad\"").setHeader("Content-Type", "application/json")
            .setBody("""{"version":"2099-01-01","source":"s","governorates":[]}"""))
        val s = store()
        val before = s.current
        assertFalse(s.refresh())
        assertSame(before, s.current)
        assertNull(cache.value)
    }

    @Test
    fun `the cache file holds the list and its tag, and anything else reads as nothing`() {
        val c = CachedPlaces(PlaceDirectory.toJson(doc("2099-01-01", "x")), "\"v9\"")
        assertEquals(c, CachedPlaces.decode(c.encode()))
        assertEquals(c.copy(etag = null), CachedPlaces.decode(c.copy(etag = null).encode()))
        assertNull(CachedPlaces.decode("{\"etag\":\"x\"}"))
        assertNull(CachedPlaces.decode("garbage"))
    }
}
